'use strict';
const timingVersion = 2;
function timing(n) {
  const lease = n === 1 ? 360 : 180;
  return { lease, scoring: lease - 15, submit: lease - 10 };
}
// Include transfer time after the page finished downloading the images.
function downloadSeconds(snap, n, now = Date.now()) {
  const { lease } = timing(n);
  return Math.max(0, lease - snap.time, lease - ((snap.expiresAt ?? Infinity) - now) / 1000);
}
module.exports = { timingVersion, timing, downloadSeconds };
