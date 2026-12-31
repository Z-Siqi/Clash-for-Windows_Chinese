"use strict";

const http = require("node:http");

// Terminate HTTP CONNECT locally. A DNS-over-TCP answer can only reach the
// core if the selector really used this outbound. No traffic is forwarded.
async function loopbackDnsProxy() {
    const targets = [];
    const sockets = new Set();
    const server = http.createServer();
    server.on("connect", (request, socket, head) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
        socket.once("end", () => socket.destroy());
        socket.once("error", () => socket.destroy());
        targets.push(request.url);
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        let buffer = head;
        const receive = (chunk) => {
            buffer = Buffer.concat([buffer, chunk]);
            if (buffer.length < 2 || buffer.length < 2 + buffer.readUInt16BE(0)) return;
            const packet = buffer.subarray(2);
            if (packet.length < 17) return socket.destroy();
            const end = packet.indexOf(0, 12);
            if (end < 12 || end + 5 > packet.length) return socket.destroy();
            const reply = Buffer.concat([
                Buffer.alloc(2),
                packet.subarray(0, 2),
                // Standard successful response with one question and one A answer.
                Buffer.from([0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0]),
                packet.subarray(12, end + 5),
                Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 1])
            ]);
            reply.writeUInt16BE(reply.length - 2);
            socket.off("data", receive);
            // Keep the CONNECT tunnel open until the resolver consumes the
            // reply. An immediate FIN can race Mihomo's DNS reader on Windows.
            socket.write(reply);
        };
        socket.on("data", receive);
        if (head.length) receive(Buffer.alloc(0));
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return {
        port: server.address().port,
        targets,
        async close() {
            for (const socket of sockets) socket.destroy();
            await new Promise((resolve) => server.close(resolve));
        }
    };
}

module.exports = { loopbackDnsProxy };
