'use strict';

const upstream = require('brace-expansion-upstream');

function expand(pattern, options) {
  return upstream.expand(pattern, options);
}

module.exports = Object.assign(expand, upstream);
