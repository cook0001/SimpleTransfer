class SoundEffects {
  constructor() {
    this.ctx = null;
    this.isMuted = localStorage.getItem('sound-muted') === 'true';
  }

  getContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  toggleMute() {
    this.isMuted = !this.isMuted;
    localStorage.setItem('sound-muted', this.isMuted ? 'true' : 'false');
    return this.isMuted;
  }

  playTone(type, freqs, duration, peakGain) {
    if (this.isMuted) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freqs[0], now);
      const step = duration / freqs.length;
      for (let i = 1; i < freqs.length; i++) {
        osc.frequency.exponentialRampToValueAtTime(freqs[i], now + step * i);
      }

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration);
    } catch {
      // Ignore autoplay blocks
    }
  }

  playSuccess() {
    this.playTone('sine', [523.25, 659.25, 783.99], 0.32, 0.12);
  }

  playJoin() {
    this.playTone('triangle', [440, 660], 0.2, 0.1);
  }

  playSend() {
    this.playTone('sine', [540, 880], 0.14, 0.07);
  }
}

export const sounds = new SoundEffects();
