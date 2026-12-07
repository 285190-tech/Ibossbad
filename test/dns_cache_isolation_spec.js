"use strict";

var test = require("tap").test;
var dns = require("dns");
var createDnsCache = require("../lib/dns-cache.js");

test("all-record lookups cannot mutate cached DNS answers", function (t) {
  var original = dns.lookup;
  dns.lookup = function (_hostname, _options, callback) {
    process.nextTick(function () {
      callback(null, [{ address: "8.8.8.8", family: 4 }]);
    });
  };
  t.teardown(function () {
    dns.lookup = original;
  });
  var cache = createDnsCache();
  cache.lookup("example.test", { all: true }, function (err, records) {
    t.error(err);
    records[0].address = "127.0.0.1";
    records.push({ address: "10.0.0.1", family: 4 });
    cache.lookup("example.test", { all: true }, function (secondErr, second) {
      t.error(secondErr);
      t.same(second, [{ address: "8.8.8.8", family: 4 }]);
      t.end();
    });
  });
});
