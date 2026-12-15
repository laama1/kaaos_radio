class ClickSound {
    // Defers audio initialization until playback is requested.
    constructor() {
        this.context = null;
    }

    // Plays a brief, decaying tone; call from a user gesture to allow audio.
    async play() {
        if (!this.context) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (!AudioContext) {
                throw new Error('Web Audio is not supported in this browser');
            }
            this.context = new AudioContext();
        }

        if (this.context.state === 'suspended') {
            await this.context.resume();
        }

        const now = this.context.currentTime;
        const oscillator = this.context.createOscillator();
        const gain = this.context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(1200, now);
        oscillator.frequency.exponentialRampToValueAtTime(400, now + 0.03);
        gain.gain.setValueAtTime(0.18, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);
        oscillator.connect(gain);
        gain.connect(this.context.destination);
        oscillator.start(now);
        oscillator.stop(now + 0.03);
    }
}
