"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { setTimeout: wait } = require("node:timers/promises");
const WebSocket = require("../../main/node_modules/ws");
const { createLoopbackController } = require("../fixtures/electron-security-smoke/loopback-controller");

test("repeated controller stream replacement retires its timers and sockets", { timeout: 15000 }, async (t) => {
    const fixture = createLoopbackController();
    const { controllerServer } = fixture;
    t.after(() => fixture.close());
    controllerServer.listen(0, "127.0.0.1");
    await once(controllerServer, "listening");
    const connect = () => new WebSocket("ws://127.0.0.1:" + controllerServer.address().port + "/connections");
    for (let index = 0; index < 20; index++) {
        const stream = connect();
        await once(stream, "open");
        assert.equal(fixture.activeStreams(), 1);
        const closed = once(stream, "close");
        stream.close();
        await closed;
        for (let attempt = 0; attempt < 50 && fixture.activeStreams(); attempt++) await wait(5);
        assert.equal(fixture.activeStreams(), 0);
    }
    const connections = [{ id: "fixture" }];
    fixture.startLoad(connections);
    const stream = connect();
    const [payload] = await once(stream, "message");
    assert.deepEqual(JSON.parse(payload).connections, connections);
    fixture.stopLoad();
    const [normal] = await once(stream, "message");
    assert.notDeepEqual(JSON.parse(normal).connections, connections);
    const closed = once(stream, "close");
    fixture.close({ graceful: true });
    const [code] = await closed;
    assert.equal(code, 1001);
    assert.equal(fixture.activeStreams(), 0);
    assert.equal(controllerServer.listening, false);
});
