let audioCtx = null;
let alarmInterval = null;

export function playAlarmTone() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const beep = (delay, freq) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, audioCtx.currentTime + delay);
      gain.gain.setValueAtTime(0.001, audioCtx.currentTime + delay);
      gain.gain.exponentialRampToValueAtTime(0.22, audioCtx.currentTime + delay + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + delay + 0.25);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(audioCtx.currentTime + delay);
      osc.stop(audioCtx.currentTime + delay + 0.26);
    };

    beep(0, 880);
    beep(0.28, 1175);
    beep(0.56, 880);
  } catch (_) {}
}

export function startAlarm(message, onShowBanner) {
  stopAlarm();
  onShowBanner?.(message);
  playAlarmTone();
  alarmInterval = setInterval(playAlarmTone, 2400);

  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification('PocketLedger Payment Alarm', {
        body: message,
        icon: './icon-192.png'
      });
    } catch (_) {}
  }
}

export function stopAlarm() {
  if (alarmInterval) {
    clearInterval(alarmInterval);
    alarmInterval = null;
  }
}

export async function requestNotificationPermission() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  return await Notification.requestPermission();
}
