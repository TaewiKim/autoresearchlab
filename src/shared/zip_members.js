"use strict";

const fs = require("fs");

const END_OF_DIRECTORY = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const DIRECTORY_ENTRY = 0x02014b50;

// The member names of a ZIP, read from its central directory; null when the
// file is not a ZIP this reads (missing, truncated, or ZIP64).
function zipMemberNames(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const tail = Buffer.alloc(Math.min(size, 22 + 0xffff));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const end = tail.lastIndexOf(END_OF_DIRECTORY);
    if (end < 0 || end + 22 > tail.length) return null;
    const count = tail.readUInt16LE(end + 10);
    const length = tail.readUInt32LE(end + 12);
    const offset = tail.readUInt32LE(end + 16);
    if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff || offset + length > size) return null;
    const directory = Buffer.alloc(length);
    fs.readSync(fd, directory, 0, length, offset);
    const names = [];
    let at = 0;
    for (let index = 0; index < count; index += 1) {
      if (at + 46 > length || directory.readUInt32LE(at) !== DIRECTORY_ENTRY) return null;
      const name = directory.readUInt16LE(at + 28);
      const extra = directory.readUInt16LE(at + 30);
      const comment = directory.readUInt16LE(at + 32);
      names.push(directory.toString("utf8", at + 46, at + 46 + name));
      at += 46 + name + extra + comment;
    }
    return names;
  } catch (error) {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = { zipMemberNames };
