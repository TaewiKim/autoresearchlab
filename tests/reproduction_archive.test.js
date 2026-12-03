"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { zipMemberNames } = require("../src/shared/zip_members");
const { foldAuthoredResults, submittedArchive } = require("../src/reporting/document_artifacts/authored");

// A ZIP of stored members, as a submission tool writes it.
function storedZip(file, members) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (bytes) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals = [];
  const entries = [];
  let offset = 0;
  for (const [name, text] of Object.entries(members)) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.from(text, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    entries.push(entry, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(members).length, 8);
  end.writeUInt16LE(Object.keys(members).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(file, Buffer.concat([...locals, directory, end]));
  return file;
}

test("the members of a submitted ZIP are read from its directory", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zip-members-"));
  const file = storedZip(path.join(dir, "reproduction.zip"), { "README.md": "S1: paired.csv", "figures/figure_1.py": "draw()" });
  assert.deepEqual(zipMemberNames(file), ["README.md", "figures/figure_1.py"]);
  fs.writeFileSync(path.join(dir, "notes.zip"), "not an archive");
  assert.equal(zipMemberNames(path.join(dir, "notes.zip")), null);
  assert.equal(zipMemberNames(path.join(dir, "absent.zip")), null);
});

// MEASURED ON cycle-a-20260919, 2026-12-03: Illustrators 222 and 223
// returned Author 340's archive with the drivers of their redrawn figures in
// it, the paper kept Author 340's, and Referee 2436 found that "the documented
// rebuild command generates superseded figures".
test("the archive an illustrator redrew after the author is the paper's archive", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "redrawn-archive-"));
  const lane = (name, minutes, result, members) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "result.json");
    fs.writeFileSync(file, JSON.stringify({ extracted_json: result }));
    const at = new Date(Date.UTC(2026, 11, 3, 17, minutes));
    fs.utimesSync(file, at, at);
    if (members) storedZip(path.join(dir, "reproduction.zip"), members);
    return { path: file, result: { extracted_json: result }, action_type: "review_round" };
  };
  const evidence = { "README.md": "index", "inputs/episodes.csv": "fit,cut", "figures/figure_1.py": "old()" };
  const author = lane("followup-author-340", 4, { status: "submitted", reproduction_archive: "reproduction.zip" }, evidence);
  const authorFold = foldAuthoredResults([author]);
  const authorZip = fs.realpathSync(path.join(root, "followup-author-340", "reproduction.zip"));
  assert.equal(authorFold.archivePath, authorZip);

  // No illustrator archive: the author's stays.
  const drawn = lane("followup-illustrator-221", 1, { status: "submitted", figures: [] });
  assert.equal(submittedArchive(authorFold, foldAuthoredResults([drawn])), authorZip);

  // Redrawn after the author, every member kept: the illustrator's, named as
  // the lane named it (an object with the absolute path).
  const redrawnDir = path.join(root, "followup-illustrator-223");
  const redrawn = lane("followup-illustrator-223", 58, {
    status: "submitted", figures: [],
    reproduction_archive: { path: path.join(redrawnDir, "reproduction.zip"), sha256: "a".repeat(64) },
  }, { ...evidence, "figures/figure_1.py": "new()", "figures/index.json": "{}" });
  const redrawnZip = fs.realpathSync(path.join(redrawnDir, "reproduction.zip"));
  assert.equal(submittedArchive(authorFold, foldAuthoredResults([drawn, redrawn])), redrawnZip);

  // An archive that dropped the author's evidence is another archive.
  const partial = lane("followup-illustrator-224", 59, { status: "submitted", figures: [], reproduction_archive: "reproduction.zip" },
    { "README.md": "index", "figures/figure_1.py": "new()" });
  assert.equal(submittedArchive(authorFold, foldAuthoredResults([drawn, redrawn, partial])), authorZip);

  // An archive from before the author's submission draws the earlier paper.
  const earlier = lane("followup-illustrator-220", 2, { status: "submitted", figures: [], reproduction_archive: "reproduction.zip" },
    { ...evidence, "figures/index.json": "{}" });
  assert.equal(submittedArchive(authorFold, foldAuthoredResults([earlier])), authorZip);

  // A draft's archive is not submitted, and a path outside the lane is not the lane's.
  const draft = lane("followup-illustrator-225", 59, { status: "draft", figures: [], reproduction_archive: "reproduction.zip" },
    { ...evidence, "figures/index.json": "{}" });
  assert.equal(submittedArchive(authorFold, foldAuthoredResults([draft])), authorZip);
  const outside = lane("followup-illustrator-226", 59, { status: "submitted", figures: [], reproduction_archive: { path: redrawnZip } });
  assert.equal(submittedArchive(authorFold, foldAuthoredResults([outside])), authorZip);

  // The author who submits again after the redraw submits the paper's archive.
  const again = lane("followup-author-341", 70, { status: "submitted", reproduction_archive: "reproduction.zip" }, evidence);
  const againFold = foldAuthoredResults([author, again]);
  assert.equal(submittedArchive(againFold, foldAuthoredResults([drawn, redrawn])),
    fs.realpathSync(path.join(root, "followup-author-341", "reproduction.zip")));
});
