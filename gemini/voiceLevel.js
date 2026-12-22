// Live の声の大きさをそろえる(2026-12-22)
// レオ: イヤホンなし(本体スピーカー)で、途中から声が小さくなる。本番はイヤホンなしでやる
// 20ms ごとに声の大きさを測り、目標の大きさになるように倍率をゆっくり変える。割れないように、大きい所はなめらかに抑える
export const TARGET_DB = -10; // 目標の大きさ(0 が最大)。前の固定2倍より少し大きめ
const GATE_DB = -50; // これより小さい所は無音とみなす(倍率を変えない)
const MIN_GAIN = 1;
const MAX_GAIN = 10;
const START_DB = -20; // 最初の見込み
const BLOCK_SEC = 0.02;

const toDb = (p) => 10 * Math.log10(p + 1e-12);

function soften(x) {
  const a = Math.abs(x);
  if (a <= 0.7) return x;
  const y = 0.7 + 0.3 * Math.tanh((a - 0.7) / 0.3);
  return x < 0 ? -y : y;
}

export class VoiceLevel {
  constructor() {
    this.power = Math.pow(10, START_DB / 10);
    this.gain = Math.pow(10, (TARGET_DB - START_DB) / 20);
    this.resetStats();
  }

  resetStats() {
    this.inSum = 0;
    this.outSum = 0;
    this.n = 0;
  }

  // samples(Float32Array)をその場で書き換える
  process(samples, rate) {
    const block = Math.max(1, Math.round(rate * BLOCK_SEC));
    for (let s = 0; s < samples.length; s += block) {
      const e = Math.min(s + block, samples.length);
      let sum = 0;
      for (let i = s; i < e; i++) sum += samples[i] * samples[i];
      const p = sum / (e - s);
      const voiced = toDb(p) > GATE_DB;
      const from = this.gain;
      if (voiced) {
        // 大きくなったら速く(約0.1秒)、小さくなったらゆっくり(約0.6秒)追いかける
        const k = 1 - Math.exp(-BLOCK_SEC / (p > this.power ? 0.1 : 0.6));
        this.power += (p - this.power) * k;
        const g = Math.pow(10, (TARGET_DB - toDb(this.power)) / 20);
        this.gain = Math.max(MIN_GAIN, Math.min(MAX_GAIN, g));
      }
      const step = (this.gain - from) / (e - s);
      let out = 0;
      for (let i = s; i < e; i++) {
        samples[i] = soften(samples[i] * (from + step * (i - s + 1)));
        out += samples[i] * samples[i];
      }
      if (voiced) {
        this.inSum += sum;
        this.outSum += out;
        this.n += e - s;
      }
    }
    return samples;
  }

  // 前に呼んでからの声の大きさ。声がなければ null
  takeStats() {
    if (!this.n) return null;
    const r = { inDb: toDb(this.inSum / this.n), outDb: toDb(this.outSum / this.n) };
    this.resetStats();
    return r;
  }
}
