const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

// Loads the browser class with an isolated Web Audio implementation.
function fixture(AudioContext) {
    const context = vm.createContext({ window: { AudioContext } });
    vm.runInContext(
        `${readFileSync(require.resolve('../scripts/click-sound.js'), 'utf8')}\nthis.ClickSound = ClickSound;`,
        context
    );
    return new context.ClickSound();
}

// Checks that clicks reuse one resumed context but create independent sound sources.
test('plays short clicks with a lazily created, reusable audio context', async () => {
    const contexts = [];
    class FakeAudioContext {
        // Records the created context and its scheduled audio nodes.
        constructor() {
            this.state = 'suspended';
            this.currentTime = 10;
            this.destination = {};
            this.oscillators = [];
            this.gains = [];
            contexts.push(this);
        }

        // Simulates unlocking audio after a user gesture.
        async resume() {
            this.state = 'running';
        }

        // Records oscillator connections and playback times.
        createOscillator() {
            const oscillator = {
                frequency: audioParam(),
                // Records the connected gain node.
                connect(target) { this.target = target; },
                // Records the scheduled start time.
                start(time) { this.started = time; },
                // Records the scheduled stop time.
                stop(time) { this.stopped = time; }
            };
            this.oscillators.push(oscillator);
            return oscillator;
        }

        // Records the gain envelope and destination.
        createGain() {
            const gain = {
                gain: audioParam(),
                // Records the audio destination.
                connect(target) { this.target = target; }
            };
            this.gains.push(gain);
            return gain;
        }
    }
    // Captures parameter changes for the generated click.
    function audioParam() {
        return {
            events: [],
            // Records the initial parameter value.
            setValueAtTime(value, time) { this.events.push(['set', value, time]); },
            // Records the parameter's exponential decay.
            exponentialRampToValueAtTime(value, time) { this.events.push(['ramp', value, time]); }
        };
    }

    const sound = fixture(FakeAudioContext);
    assert.equal(contexts.length, 0);
    await sound.play();
    await sound.play();
    assert.equal(contexts.length, 1);
    const context = contexts[0];
    assert.equal(context.state, 'running');
    assert.equal(context.oscillators.length, 2);
    assert.notEqual(context.oscillators[0], context.oscillators[1]);
    assert.equal(context.oscillators[0].target, context.gains[0]);
    assert.equal(context.gains[0].target, context.destination);
    assert.equal(context.oscillators[0].started, 10);
    assert.equal(context.oscillators[0].stopped, 10.03);
    assert.deepEqual(context.gains[0].gain.events, [['set', 0.18, 10], ['ramp', 0.001, 10.03]]);
});

// Verifies unsupported browsers and failed audio unlocking report errors.
test('rejects playback when Web Audio is unavailable or cannot resume', async () => {
    await assert.rejects(fixture(undefined).play(), /Web Audio is not supported/);
    class BlockedAudioContext {
        // Simulates a suspended browser audio context.
        constructor() { this.state = 'suspended'; }

        // Simulates a rejected unlock request.
        async resume() { throw new Error('resume failed'); }
    }
    await assert.rejects(fixture(BlockedAudioContext).play(), /resume failed/);
});

// Exercises the site's real initialization and click handlers with isolated controls.
test('play/pause buttons share click feedback without blocking playback', async () => {
    const players = [];
    const sounds = [];
    const errors = [];
    const buttons = ['live', '247stream', 'chip', 'chillout'].map((name) => {
        // Supplies each station selector's data attribute.
        const button = new EventTarget();
        button.dataset = { station: name };
        // Accepts station accessibility attributes.
        button.setAttribute = function setAttribute() {};
        return button;
    });
    const template = { content: { firstElementChild: {
        // Creates the elements populated by site initialization.
        cloneNode() {
            const controls = new Map();
            return {
                // Accepts player accessibility attributes.
                setAttribute() {},
                // Returns a stable element for each selector.
                querySelector(selector) {
                    if (!controls.has(selector)) {
                        controls.set(selector, {
                            // Accepts label attributes.
                            setAttribute() {}
                        });
                    }
                    return controls.get(selector);
                }
            };
        }
    } } };
    const track = {
        style: {},
        // Accepts generated player panels.
        appendChild() {}
    };
    class FakePlayer {
        // Provides a playable button and a disposable listener signal.
        constructor(container) {
            this.container = container;
            this.audio = new EventTarget();
            this.playPauseBtn = new EventTarget();
            this.listeners = new AbortController();
            this.clicks = 0;
            this.playPauseBtn.addEventListener('click', () => {
                // Represents the player's independent playback handler.
                this.clicks += 1;
            }, { signal: this.listeners.signal });
            players.push(this);
        }
    }
    class FakeClickSound {
        // Records whether the site shares one sound instance.
        constructor() {
            this.plays = 0;
            this.context = null;
            sounds.push(this);
        }

        // Simulates successful and failed click playback.
        play() {
            this.plays += 1;
            this.context = { state: 'running' };
            return this.plays === 2 ? Promise.reject(new Error('audio failed')) : Promise.resolve();
        }
    }
    const context = vm.createContext({
        IcecastPlayer: FakePlayer,
        ClickSound: FakeClickSound,
        // Keeps this click-sound test independent of the upcoming-events API.
        get_seuraavat: class {
            // Avoids starting a network request during site initialization.
            load() {}
        },
        onParticleOverlap: null,
        // Supplies the unused visualizer hook.
        setupAnalyser() {},
        console: {
            // Ignores existing station-selection logging.
            log() {},
            // Records sound errors for verification.
            error(...args) { errors.push(args); }
        },
        document: {
            // Returns the station selector controls.
            querySelectorAll() { return buttons; },
            // Returns the carousel or player template.
            getElementById(id) { return id === 'playerTrack' ? track : template; }
        }
    });
    vm.runInContext(readFileSync(require.resolve('../scripts/main.js'), 'utf8'), context);
    assert.equal(sounds.length, 1);
    context.onParticleOverlap();
    assert.equal(sounds[0].plays, 0);
    for (const player of players) {
        player.playPauseBtn.dispatchEvent(new Event('click'));
        player.playPauseBtn.dispatchEvent(new Event('click'));
        assert.equal(player.clicks, 2);
    }
    await new Promise(setImmediate);
    assert.equal(sounds[0].plays, 8);
    assert.equal(errors.length, 1);
    assert.match(errors[0][1].message, /audio failed/);
    context.onParticleOverlap();
    assert.equal(sounds[0].plays, 9);
    sounds[0].context.state = 'suspended';
    context.onParticleOverlap();
    assert.equal(sounds[0].plays, 9);
    players[0].listeners.abort();
    players[0].playPauseBtn.dispatchEvent(new Event('click'));
    assert.equal(sounds[0].plays, 9);

    const disabledContext = vm.createContext({ ...context, onParticleOverlap: null });
    const disabledSource = readFileSync(require.resolve('../scripts/main.js'), 'utf8')
        .replace('const PARTICLE_OVERLAP_SOUND_ENABLED = true;', 'const PARTICLE_OVERLAP_SOUND_ENABLED = false;');
    vm.runInContext(disabledSource, disabledContext);
    players[4].playPauseBtn.dispatchEvent(new Event('click'));
    assert.equal(sounds[1].plays, 1);
    disabledContext.onParticleOverlap();
    assert.equal(sounds[1].plays, 1);
});
