"use strict";

// The lowest venues the owner publishes in.
//
// OWNER DECISION 2026-12-04: a paper is not retargeted below the main robotics
// conferences and journals -- IEEE Robotics and Automation Letters, ICRA, IROS
// and CoRL. A result that falls below even their bar stops the paper and goes
// back to research as a request to extend the experiments (a released
// benchmark, an independent workload), rather than to a smaller venue.
//
// MEASURED ON cycle-a-20260919, 2026-12-04: with retargeting and no
// floor, the paper went from RSS 2027 to IEEE SMC 2027 (a 55% acceptance rate)
// to ECTI-CON 2027 (65%, whose 2027 author instructions were not yet
// published) within two hours. The novelty referee judged it far below SMC:
// one synthetic bank, one geometry, one friction setting and six anchors, and
// no second workload. That is the research's shortfall, and the owner's
// direction of 02:34 the same day was to close it with experiments.
//
// The list is the owner's and names these venues only: a venue of comparable
// standing that is not on it is not recognized as one, and a paper moved down
// is sent to one of these.

const FLOOR_VENUES = [
  { name: "IEEE Robotics and Automation Letters (RA-L)", pattern: /robotics and automation letters|\bra-?l\b/i },
  { name: "IEEE International Conference on Robotics and Automation (ICRA)", pattern: /international conference on robotics and automation|\bicra\b/i },
  { name: "IEEE/RSJ International Conference on Intelligent Robots and Systems (IROS)", pattern: /intelligent robots and systems|\biros\b/i },
  { name: "Conference on Robot Learning (CoRL)", pattern: /conference on robot learning|\bcorl\b/i },
];

function isFloorVenue(name) {
  const said = String(name == null ? "" : name);
  return FLOOR_VENUES.some((venue) => venue.pattern.test(said));
}

const FLOOR_NAMES = FLOOR_VENUES.map((venue) => venue.name);

module.exports = { FLOOR_NAMES, FLOOR_VENUES, isFloorVenue };
