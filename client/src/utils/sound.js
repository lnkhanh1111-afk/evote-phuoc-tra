// Hiệu ứng âm thanh & nhạc chuông báo biểu quyết sử dụng Web Audio API (không cần tải file mp3 ngoài)
class SoundManager {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.unlockBound = false;
    this.musicTimer = null;
    this.musicGain = null;
    this.musicStep = 0;
    this.isMusicPlaying = false;
  }

  init() {
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    return this.ctx;
  }

  // Mở khóa AudioContext sau thao tác chạm đầu tiên (bắt buộc trên iPad / Android / Chrome)
  unlock() {
    try {
      const ctx = this.init();
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
    } catch (e) {}
  }

  bindAutoUnlock() {
    if (this.unlockBound || typeof window === 'undefined') return;
    this.unlockBound = true;
    const handler = () => {
      this.unlock();
    };
    window.addEventListener('pointerdown', handler, { passive: true });
    window.addEventListener('touchstart', handler, { passive: true });
    window.addEventListener('keydown', handler, { passive: true });
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled) {
      this.stopVotingMusic();
    }
  }

  isReady() {
    if (!this.enabled) return false;
    try {
      const ctx = this.init();
      if (!ctx) return false;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  // Phát một nốt chuông êm dịu có họa âm để dễ nghe trong hội trường
  playBellNote(freq, startTime, duration = 0.45, volume = 0.22, wave = 'sine') {
    const ctx = this.ctx;
    if (!ctx) return;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(freq, startTime);

    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(volume, startTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);

    // Họa âm nhẹ (quãng tám trên) tạo tiếng chuông trang trọng
    const overtone = ctx.createOscillator();
    const overtoneGain = ctx.createGain();
    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 2, startTime);

    overtoneGain.gain.setValueAtTime(0.0001, startTime);
    overtoneGain.gain.linearRampToValueAtTime(volume * 0.22, startTime + 0.01);
    overtoneGain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration * 0.6);

    overtone.connect(overtoneGain);
    overtoneGain.connect(ctx.destination);
    overtone.start(startTime);
    overtone.stop(startTime + duration * 0.65);
  }

  // Âm thanh khi bấm biểu quyết thành công
  playVoteSuccess() {
    try {
      if (!this.isReady()) return;
      const now = this.ctx.currentTime;
      this.playBellNote(587.33, now, 0.25, 0.22, 'sine');       // D5
      this.playBellNote(880.0, now + 0.1, 0.45, 0.25, 'sine');  // A5
    } catch (e) {}
  }

  // Nhạc chuông trang trọng khi BẮT ĐẦU mở biểu quyết (dễ nghe trên tablet & loa hội trường)
  playStartVoting() {
    try {
      if (!this.isReady()) return;
      const now = this.ctx.currentTime;
      // Cụm 1: Báo hiệu mở phiên biểu quyết (C5 - E5 - G5 - C6)
      this.playBellNote(523.25, now, 0.45, 0.26, 'triangle');        // C5
      this.playBellNote(659.25, now + 0.16, 0.45, 0.26, 'triangle'); // E5
      this.playBellNote(783.99, now + 0.32, 0.45, 0.26, 'triangle'); // G5
      this.playBellNote(1046.5, now + 0.48, 0.95, 0.3, 'sine');      // C6 ngân dài
      // Cụm 2: Nhắc lại nhẹ cho hội trường chú ý
      this.playBellNote(783.99, now + 1.15, 0.4, 0.18, 'sine');      // G5
      this.playBellNote(1046.5, now + 1.32, 0.85, 0.22, 'sine');     // C6
    } catch (e) {}
  }

  // Nhạc nhắc nhẹ định kỳ khi phiên biểu quyết vẫn đang mở mà đại biểu chưa bấm chọn
  playVotingReminder() {
    try {
      if (!this.isReady()) return;
      const now = this.ctx.currentTime;
      this.playBellNote(783.99, now, 0.32, 0.18, 'sine');       // G5
      this.playBellNote(659.25, now + 0.18, 0.48, 0.16, 'sine'); // E5
    } catch (e) {}
  }

  // Tiếng tíc nhắc 5 giây cuối
  playCountdownTick(secondsLeft = 5) {
    try {
      if (!this.isReady()) return;
      const now = this.ctx.currentTime;
      const freq = secondsLeft <= 1 ? 1046.5 : 880.0;
      const vol = secondsLeft <= 1 ? 0.22 : 0.14;
      this.playBellNote(freq, now, 0.12, vol, 'triangle');
    } catch (e) {}
  }

  // Chuông báo đã KHÓA biểu quyết / hết thời gian
  playVotingLocked() {
    try {
      if (!this.isReady()) return;
      const now = this.ctx.currentTime;
      this.playBellNote(783.99, now, 0.28, 0.24, 'triangle');       // G5
      this.playBellNote(587.33, now + 0.18, 0.28, 0.24, 'triangle'); // D5
      this.playBellNote(523.25, now + 0.36, 0.75, 0.28, 'sine');     // C5
    } catch (e) {}
  }

  // Nhạc công bố kết quả trên màn hình hội trường
  playResultPublished(isPassed = true) {
    try {
      if (!this.isReady()) return;
      const now = this.ctx.currentTime;
      if (isPassed) {
        // Hợp âm trưởng trang trọng chúc mừng Nghị quyết được thông qua
        this.playBellNote(523.25, now, 0.4, 0.24, 'triangle');       // C5
        this.playBellNote(659.25, now + 0.14, 0.4, 0.24, 'triangle'); // E5
        this.playBellNote(783.99, now + 0.28, 0.45, 0.26, 'triangle'); // G5
        this.playBellNote(523.25, now + 0.44, 1.2, 0.18, 'sine');     // C5 chord
        this.playBellNote(659.25, now + 0.44, 1.2, 0.18, 'sine');     // E5 chord
        this.playBellNote(783.99, now + 0.44, 1.2, 0.2, 'sine');      // G5 chord
        this.playBellNote(1046.5, now + 0.44, 1.3, 0.24, 'sine');     // C6 chord
      } else {
        this.playBellNote(440.0, now, 0.45, 0.2, 'sine');             // A4
        this.playBellNote(392.0, now + 0.25, 0.7, 0.2, 'sine');       // G4
      }
    } catch (e) {}
  }

  // Nhạc nền nhẹ nhàng, trang trọng phát liên tục trong suốt thời gian mở biểu quyết
  startVotingMusic(volumeScale = 1) {
    if (!this.enabled || this.isMusicPlaying) return;
    try {
      if (!this.isReady()) return;
      const ctx = this.ctx;

      // Tạo node gain tổng để fade-in / fade-out mượt mà không bị bụp loa
      const masterGain = ctx.createGain();
      const targetVol = 0.22 * volumeScale;
      masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
      masterGain.gain.linearRampToValueAtTime(targetVol, ctx.currentTime + 0.6);
      masterGain.connect(ctx.destination);

      this.musicGain = masterGain;
      this.isMusicPlaying = true;
      this.musicStep = 0;

      // Vòng hợp âm 4 ô nhịp trang trọng & năng động (C - G - Am - F), mỗi bước = 0.5 nhịp (~265ms, ~113 BPM)
      const chords = [
        { bass: 130.81, arp: [261.63, 329.63, 392.0, 523.25] }, // C major
        { bass: 98.0,   arp: [246.94, 293.66, 392.0, 493.88] }, // G major
        { bass: 110.0,  arp: [220.0,  261.63, 329.63, 440.0] }, // A minor
        { bass: 87.31,  arp: [220.0,  261.63, 349.23, 440.0] }  // F major
      ];

      const stepMs = 270;
      const playStep = () => {
        if (!this.isMusicPlaying || !this.musicGain || !this.ctx || !this.enabled) return;
        const now = this.ctx.currentTime;
        const chordIdx = Math.floor(this.musicStep / 8) % chords.length;
        const beatInBar = this.musicStep % 8;
        const chord = chords[chordIdx];

        // Bass ấm đầu nhịp
        if (beatInBar === 0 || beatInBar === 4) {
          const bassOsc = this.ctx.createOscillator();
          const bassGain = this.ctx.createGain();
          bassOsc.type = 'sine';
          bassOsc.frequency.setValueAtTime(chord.bass, now);
          bassGain.gain.setValueAtTime(0.0001, now);
          bassGain.gain.linearRampToValueAtTime(0.38, now + 0.03);
          bassGain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
          bassOsc.connect(bassGain);
          bassGain.connect(this.musicGain);
          bassOsc.start(now);
          bassOsc.stop(now + 1.0);
        }

        // Pad / marimba arpeggio nhẹ nhàng giữ nhịp thời gian biểu quyết
        const noteFreq = chord.arp[beatInBar % chord.arp.length];
        const arpOsc = this.ctx.createOscillator();
        const arpGain = this.ctx.createGain();
        arpOsc.type = 'triangle';
        arpOsc.frequency.setValueAtTime(noteFreq, now);
        arpGain.gain.setValueAtTime(0.0001, now);
        arpGain.gain.linearRampToValueAtTime(beatInBar % 2 === 0 ? 0.2 : 0.12, now + 0.015);
        arpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
        arpOsc.connect(arpGain);
        arpGain.connect(this.musicGain);
        arpOsc.start(now);
        arpOsc.stop(now + 0.4);

        // Nhịp gõ nhẹ tạo cảm giác đồng hồ đếm ngược
        if (beatInBar % 2 === 0) {
          const tickOsc = this.ctx.createOscillator();
          const tickGain = this.ctx.createGain();
          tickOsc.type = 'sine';
          tickOsc.frequency.setValueAtTime(beatInBar === 0 ? 1567.98 : 1318.51, now);
          tickGain.gain.setValueAtTime(0.0001, now);
          tickGain.gain.linearRampToValueAtTime(0.045, now + 0.005);
          tickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
          tickOsc.connect(tickGain);
          tickGain.connect(this.musicGain);
          tickOsc.start(now);
          tickOsc.stop(now + 0.07);
        }

        this.musicStep++;
      };

      playStep();
      this.musicTimer = setInterval(playStep, stepMs);
    } catch (e) {
      this.stopVotingMusic();
    }
  }

  stopVotingMusic() {
    this.isMusicPlaying = false;
    if (this.musicTimer) {
      clearInterval(this.musicTimer);
      this.musicTimer = null;
    }
    const g = this.musicGain;
    this.musicGain = null;
    if (g && this.ctx) {
      try {
        const now = this.ctx.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(Math.max(0.0001, g.gain.value || 0.05), now);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
        setTimeout(() => {
          try { g.disconnect(); } catch (e) {}
        }, 380);
      } catch (e) {
        try { g.disconnect(); } catch (err) {}
      }
    }
  }

  // Chuông thử để kiểm tra loa / mở khóa âm thanh trên thiết bị
  playTestChime() {
    try {
      if (!this.isReady()) return;
      const now = this.ctx.currentTime;
      this.playBellNote(523.25, now, 0.22, 0.22, 'sine');       // C5
      this.playBellNote(659.25, now + 0.12, 0.3, 0.22, 'sine'); // E5
      this.playBellNote(783.99, now + 0.24, 0.45, 0.24, 'sine'); // G5
    } catch (e) {}
  }
}

export const sounds = new SoundManager();
