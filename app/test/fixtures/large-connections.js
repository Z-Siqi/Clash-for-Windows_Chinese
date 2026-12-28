"use strict";

function largeConnections(count = 100000, traffic = 0) {
    return Array.from({ length: count }, (_, index) => ({
        id: `connection-${index}`,
        start: new Date(1700000000000 + index * 1000).toISOString(),
        upload: index + traffic,
        download: index * 2 + traffic * 2,
        chains: ["DIRECT"],
        rule: "Match",
        rulePayload: "",
        metadata: {
            host: `host-${index}.test`,
            network: index % 2 ? "udp" : "tcp",
            type: "Socks5",
            sourceIP: "10.0.0.1",
            sourcePort: String((index % 65535) + 1),
            destinationIP: "198.18.0.1",
            destinationPort: "443",
            processPath: "C:\\test\\process.exe",
            dnsMode: "fake-ip"
        }
    }));
}

// Build the wire format directly inside the worker test's time budget.
// connection-model.test.js compares the whole result with the object fixture.
function largeConnectionsPayload() {
    const rows = new Array(100000);
    const base = 1700000000000;
    const suffix =
        '"destinationIP":"198.18.0.1","destinationPort":"443","processPath":"C:\\\\test\\\\process.exe","dnsMode":"fake-ip"}}';
    let minute;
    for (let i = 0; i < rows.length; i++) {
        const second = (base / 1000 + i) % 60;
        if (!i || !second) minute = new Date(base + i * 1000).toISOString().slice(0, 17);
        const start = minute + (second < 10 ? "0" : "") + second + ".000Z";
        rows[i] =
            `{"id":"connection-${i}","start":"${start}","upload":${i},"download":${2 * i},` +
            '"chains":["DIRECT"],"rule":"Match","rulePayload":"","metadata":{' +
            `"host":"host-${i}.test","network":"${i % 2 ? "udp" : "tcp"}",` +
            `"type":"Socks5","sourceIP":"10.0.0.1","sourcePort":"${(i % 65535) + 1}",` +
            suffix;
    }
    return '{"connections":[' + rows.join(",") + '],"uploadTotal":123}';
}

module.exports = { largeConnections, largeConnectionsPayload };
