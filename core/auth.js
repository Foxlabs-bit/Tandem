'use strict';
const crypto = require('crypto');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
module.exports = {
  newKey: () => crypto.randomBytes(12).toString('base64url'),
  newId: () => crypto.randomBytes(8).toString('hex'),
  token: key => sha('dc-auth:' + key),
  groupId: key => sha('dc-group:' + key).slice(0, 16),
  safeEq(a, b) {
    const x = Buffer.from(String(a)), y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  },
};
