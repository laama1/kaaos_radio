const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

// Loads rendering helpers without starting the animation or requiring a browser.
function collisionFixture(enabled = true) {
    const source = readFileSync(require.resolve('../scripts/constellation.js'), 'utf8')
        .replace('const PARTICLE_COLLISION_ENABLED = true;', `const PARTICLE_COLLISION_ENABLED = ${enabled};`);
    const context = vm.createContext({
        document: {
            // Supplies the canvas context captured by the script's declarations.
            getElementById() {
                return {
                    // Rendering is not needed for collision tests.
                    getContext() {
                        return {};
                    }
                };
            }
        }
    });
    vm.runInContext(source.slice(0, source.lastIndexOf('\nresizeConstellation();')), context);
    return context;
}

// Checks realistic frame-sampled pulse timing on both sides of the speed threshold.
test('tempo estimator measures rhythmic peaks and scales speed only above 145 BPM', () => {
    const context = collisionFixture();
    for (const bpm of [90, 120, 145, 150, 180, 210]) {
        const estimator = vm.runInContext('new BeatTempoEstimator()', context);
        for (let frame = 0; frame < 60 * 10; frame += 1) {
            const time = frame / 60;
            const phase = time % (60 / bpm);
            estimator.sample(0.01 + 0.8 * Math.exp(-phase / 0.025), time);
        }
        assert.ok(Math.abs(estimator.bpm - bpm) < 7, `${bpm}: ${estimator.bpm}`);
        for (let frame = 600; frame < 780; frame += 1) {
            estimator.sample(0, frame / 60);
        }
        assert.equal(estimator.bpm, null);
    }
    assert.equal(context.getTempoSpeedMultiplier(null), 1);
    assert.equal(context.getTempoSpeedMultiplier(120), 1);
    assert.equal(context.getTempoSpeedMultiplier(145), 1);
    assert.equal(context.getTempoSpeedMultiplier(174), 1.2);
});

// Clears an established tempo when subsequent beats are irregular.
test('tempo estimator drops unreliable timing', () => {
    const context = collisionFixture();
    const estimator = vm.runInContext('new BeatTempoEstimator()', context);
    for (let frame = 0; frame < 360; frame += 1) {
        const time = frame / 60;
        estimator.sample(0.01 + 0.8 * Math.exp(-(time % 0.4) / 0.025), time);
    }
    assert.ok(estimator.bpm > 145);
    for (let frame = 360; frame < 420; frame += 1) {
        const time = frame / 60;
        const phase = (time - 6) % 0.65;
        estimator.sample(0.01 + 0.8 * Math.exp(-phase / 0.025), time);
    }
    assert.equal(estimator.bpm, null);
});

// Prevents unmodulated energy and silence from being mistaken for a rhythm.
test('tempo estimator rejects silence and steady energy', () => {
    const context = collisionFixture();
    for (const energy of [0, 0.3]) {
        const estimator = vm.runInContext('new BeatTempoEstimator()', context);
        for (let frame = 0; frame < 600; frame += 1) {
            estimator.sample(energy, frame / 60);
        }
        assert.equal(estimator.bpm, null);
    }
});

// Confirms starting another station keeps prior sources audible without duplicate connections.
test('audio analyser retains and reuses sources for simultaneous streams', async () => {
    const context = collisionFixture();
    const sources = [];
    const analyser = {
        frequencyBinCount: 64,
        // Records the single shared output connection.
        connect(destination) {
            this.destination = destination;
        }
    };
    context.window = {
        AudioContext: class {
            // Provides a fake destination for the shared analyser.
            constructor() {
                this.destination = {};
            }

            // Returns the shared frequency analyser.
            createAnalyser() {
                return analyser;
            }

            // Tracks connections without touching real audio hardware.
            createMediaElementSource(audio) {
                const source = {
                    audio,
                    connections: [],
                    // Records every connection to detect duplicate routing.
                    connect(target) {
                        this.connections.push(target);
                    },
                    // Fails if switching disconnects a stream.
                    disconnect() {
                        assert.fail('Existing audio source must remain connected');
                    }
                };
                sources.push(source);
                return source;
            }

            // Simulates a resumed audio context.
            async resume() {}
        }
    };
    const first = {};
    const second = {};
    await context.setupAnalyser(first);
    await context.setupAnalyser(second);
    await context.setupAnalyser(first);
    assert.equal(sources.length, 2);
    for (const source of sources) {
        assert.deepEqual(source.connections, [analyser]);
    }
});

// Verifies the default scale doubles both velocity components without changing direction.
test('PARTICLE_SPEED doubles initial particle velocities', () => {
    const context = collisionFixture();
    context.window = { innerWidth: 800, innerHeight: 600 };
    vm.runInContext('Math.random = () => 0.75; createParticles();', context);
    const velocities = vm.runInContext('particles.map(p => [p.velocityX, p.velocityY])', context);
    assert.ok(velocities.length > 0);
    for (const [x, y] of velocities) {
        assert.equal(x, (0.75 - 0.5) * 0.24 * 2);
        assert.equal(y, (0.75 - 0.5) * 0.24 * 2);
    }
});

// Verifies size bounds scale with the shorter viewport side, including after resizing.
test('particle sizes scale with viewport dimensions', () => {
    const context = collisionFixture();
    for (const [width, height] of [[400, 800], [1920, 1080], [1080, 1920]]) {
        context.window = { innerWidth: width, innerHeight: height };
        for (const random of [0, 0.5, 0.999999]) {
            vm.runInContext(`Math.random = () => ${random}; createParticles();`, context);
            const sizes = vm.runInContext('particles.map(p => p.size)', context);
            const shorterSide = Math.min(width, height);
            const expected = shorterSide * (0.001 + random * (0.0025 - 0.001));
            assert.ok(sizes.length > 0);
            for (const size of sizes) {
                assert.equal(size, expected);
                assert.ok(size >= shorterSide * 0.001);
                assert.ok(size <= shorterSide * 0.0025);
            }
        }
    }
});

// Exercises actual rendering thresholds before and after viewport changes.
test('connection distance scales with the shorter viewport dimension', () => {
    const context = collisionFixture(false);
    let connections = 0;
    context.requestAnimationFrame = function requestAnimationFrame() {
        // Avoids scheduling another frame during synchronous rendering tests.
        return 1;
    };
    context.connections = {
        // Counts rendered particle connections.
        record() {
            connections += 1;
        }
    };
    vm.runInContext(`
        canvasContext.clearRect = () => {};
        canvasContext.beginPath = () => {};
        canvasContext.moveTo = () => {};
        canvasContext.lineTo = () => connections.record();
        canvasContext.stroke = () => {};
        drawParticleHole = () => {};
        drawHoleOverlaps = () => {};
    `, context);
    for (const [width, height] of [[400, 800], [1920, 1080], [1080, 1920]]) {
        context.window = { innerWidth: width, innerHeight: height };
        const threshold = Math.min(width, height) * 0.25;
        for (const distance of [threshold - 0.01, threshold, threshold + 0.01]) {
            connections = 0;
            vm.runInContext(`
                particles.length = 0;
                particles.push(
                    { x: 0, y: 0, velocityX: 0, velocityY: 0, size: 1 },
                    { x: ${distance}, y: 0, velocityX: 0, velocityY: 0, size: 1 }
                );
                drawConstellation();
            `, context);
            assert.equal(connections, distance < threshold ? 1 : 0);
        }
    }
});

// Ensures resizing scales existing sizes without rerandomizing or compounding the scale.
test('resizing preserves proportional particle sizes', () => {
    const context = collisionFixture();
    context.window = { innerWidth: 800, innerHeight: 600 };
    vm.runInContext('createParticles();', context);
    const original = Array.from(vm.runInContext('particles.map(p => p.size)', context));
    vm.runInContext('Math.random = () => { throw new Error("Unexpected random resize"); };', context);
    for (const [width, height, scale] of [
        [1600, 1200, 2], [1200, 1600, 2], [400, 300, 0.5], [800, 600, 1]
    ]) {
        context.window = { innerWidth: width, innerHeight: height };
        context.updateParticleScale();
        const sizes = vm.runInContext('particles.map(p => p.size)', context);
        for (let index = 0; index < sizes.length; index += 1) {
            assert.ok(Math.abs(sizes[index] - original[index] * scale) < 1e-10);
        }
    }
});

// Checks unequal overlapping radii, diagonal collisions, and coincident centers.
test('overlapping holes reflect across the contact tangent with radius-weighted speeds', () => {
    const context = collisionFixture();
    for (const [x, y] of [[19.99, 0], [8, 10], [0, 0]]) {
        const pair = [
            { x: 0, y: 0, radius: 7, velocityX: 0.12, velocityY: 0.05 },
            { x, y, radius: 13, velocityX: -0.06, velocityY: -0.02 }
        ];
        const speeds = pair.map(function speed(particle) {
            // Captures incoming speeds for radius-weighted response checks.
            return Math.hypot(particle.velocityX, particle.velocityY);
        });
        context.resolveParticleCollisions(pair);
        const [first, second] = pair;
        assert.ok(Math.abs(Math.hypot(second.x - first.x, second.y - first.y) - 20) < 1e-10);
        const normalX = (second.x - first.x) / 20;
        const normalY = (second.y - first.y) / 20;
        const incoming = [[0.12, 0.05], [-0.06, -0.02]];
        for (let index = 0; index < pair.length; index += 1) {
            const scale = 2 * pair[1 - index].radius / 20;
            const expected = speeds[index] * scale;
            assert.ok(Math.abs(Math.hypot(pair[index].velocityX, pair[index].velocityY) - expected) < 1e-10);
            const [vx, vy] = incoming[index];
            assert.ok(Math.abs(pair[index].velocityX * normalX + pair[index].velocityY * normalY
                + (vx * normalX + vy * normalY) * scale) < 1e-10);
            assert.ok(Math.abs(-pair[index].velocityX * normalY + pair[index].velocityY * normalX
                - (-vx * normalY + vy * normalX) * scale) < 1e-10);
        }
        assert.ok((second.x - first.x) * (second.velocityX - first.velocityX)
            + (second.y - first.y) * (second.velocityY - first.velocityY) > 0);
        const velocities = pair.map(function velocity(particle) {
            // Records the collision response before the next animation step.
            return [particle.velocityX, particle.velocityY];
        });
        for (const particle of pair) {
            particle.x += particle.velocityX;
            particle.y += particle.velocityY;
        }
        context.resolveParticleCollisions(pair);
        assert.deepEqual(pair.map(function velocity(particle) {
            // Confirms departing particles do not turn again.
            return [particle.velocityX, particle.velocityY];
        }), velocities);
    }
});

// Verifies direct reversals, glancing reflections, separating pairs, and existing speed limits.
test('contact tangent handles head-on and glancing hits without repeated bounces', () => {
    const context = collisionFixture();
    for (const [vx, vy] of [[0.1, 0], [0.1, 0.07], [10, 4]]) {
        const pair = [
            { x: 0, y: 0, radius: 10, velocityX: vx, velocityY: vy },
            { x: 19, y: 0, radius: 10, velocityX: -vx, velocityY: -vy }
        ];
        context.resolveParticleCollisions(pair);
        assert.equal(pair[0].velocityX, -Math.min(3, vx));
        assert.equal(pair[0].velocityY, Math.min(3, vy));
        assert.equal(pair[1].velocityX, Math.min(3, vx));
        assert.equal(pair[1].velocityY, -Math.min(3, vy));
    }
    const separating = [
        { x: 0, y: 0, radius: 10, velocityX: -0.1, velocityY: 0.03 },
        { x: 19, y: 0, radius: 10, velocityX: 0.1, velocityY: -0.02 }
    ];
    context.resolveParticleCollisions(separating);
    assert.equal(separating[0].velocityX, -0.1);
    assert.equal(separating[1].velocityX, 0.1);
    assert.equal(separating[1].x - separating[0].x, 20);
});

// Checks equal-size collisions and unequal radii in both pair orders.
test('collision speed weighting accelerates smaller holes and slows larger holes', () => {
    const context = collisionFixture();
    for (const [firstRadius, secondRadius] of [[5, 15], [15, 5], [10, 10], [0.1, 100]]) {
        const pair = [
            { x: 0, y: 0, radius: firstRadius, velocityX: 0.1, velocityY: 0 },
            { x: 1, y: 0, radius: secondRadius, velocityX: -0.1, velocityY: 0 }
        ];
        context.resolveParticleCollisions(pair);
        for (let index = 0; index < pair.length; index += 1) {
            const speed = Math.hypot(pair[index].velocityX, pair[index].velocityY);
            const expected = 0.1 * 2 * pair[1 - index].radius / (firstRadius + secondRadius);
            assert.ok(Math.abs(speed - expected) < 1e-10);
            assert.ok(Number.isFinite(speed) && speed > 0 && speed < 0.2);
        }
    }
});

// Ensures touching or separate hole edges keep their original motion at any scale.
test('holes collide only when their rendered radii overlap', () => {
    const context = collisionFixture();
    for (const [radius, distance] of [[2, 5], [7, 14], [10, 20.01], [40, 100]]) {
        const pair = [
            { x: 0, y: 0, radius, velocityX: 0.1, velocityY: 0.03 },
            { x: distance, y: 0, radius, velocityX: -0.1, velocityY: 0.02 }
        ];
        const before = structuredClone(pair);
        context.resolveParticleCollisions(pair);
        assert.deepEqual(pair, before);
    }
});

// Confirms audio-expanded holes collide even beyond the former fixed distance.
test('collision separation includes audio-reactive radius growth', () => {
    const context = collisionFixture();
    const radius = context.getParticleRadius({ size: 2 }, 0.5, 0.5);
    assert.equal(radius, 28);
    const pair = [
        { x: 0, y: 0, radius, velocityX: 0.1, velocityY: 0 },
        { x: 50, y: 0, radius, velocityX: -0.1, velocityY: 0 }
    ];
    context.resolveParticleCollisions(pair);
    assert.equal(pair[1].x - pair[0].x, 56);
});

// Confirms the existing feature flag disables both separation and direction changes.
test('collision flag disables the response', () => {
    const context = collisionFixture(false);
    const pair = [
        { x: 0, y: 0, radius: 10, velocityX: 0.1, velocityY: 0 },
        { x: 5, y: 0, radius: 10, velocityX: -0.1, velocityY: 0 }
    ];
    const before = structuredClone(pair);
    context.resolveParticleCollisions(pair);
    assert.deepEqual(pair, before);
});
