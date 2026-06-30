import * as Tone from "tone";

export type SoundSceneId = "deep" | "study" | "calm" | "night" | "recovery" | "lofi";
export type FocusSoundPresetId = Exclude<SoundSceneId, "lofi">;
export type SoundLayerId = "harmony" | "pulse" | "texture" | "rhythm" | "bass" | "dust";

export type SoundScene = {
  id: SoundSceneId;
  label: string;
  mood: string;
  mode: "focus" | "lofi";
  root: string;
  chord: string[];
  filter: number;
  tempo: number;
  noise: "pink" | "brown" | "white";
  defaultIntensity: number;
  defaultMotion: number;
  layers: SoundLayerId[];
};

export type SoundLayerLevels = Partial<Record<SoundLayerId, number>>;

export type SoundLayerMeta = {
  id: SoundLayerId;
  label: string;
  description: string;
  group: "focus" | "lofi" | "texture";
};

export type RunningToneEngine = {
  getSceneId: () => SoundSceneId;
  crossfadeTo: (sceneId: SoundSceneId, params?: Partial<SoundEngineParams>) => Promise<void>;
  setIntensity: (value: number) => void;
  setMotion: (value: number) => void;
  setLayerVolume: (layerId: SoundLayerId, value: number) => void;
  stop: () => void;
};

export type SoundEngineParams = {
  sceneId: SoundSceneId;
  intensity: number;
  motion: number;
  layers: SoundLayerLevels;
};

type Disposable = { dispose: () => unknown };

type SceneRuntime = {
  scene: SoundScene;
  master: Tone.Gain;
  layerGains: Partial<Record<SoundLayerId, Tone.Gain>>;
  layerMax: Partial<Record<SoundLayerId, number>>;
  setIntensity: (value: number) => void;
  setMotion: (value: number) => void;
  fadeIn: (seconds?: number) => void;
  fadeOutAndDispose: (seconds?: number) => void;
};

export const soundScenes: SoundScene[] = [
  {
    id: "deep",
    label: "Deep Flow",
    mood: "Slow harmonic bed, low pulse, brown texture",
    mode: "focus",
    root: "C2",
    chord: ["C3", "G3", "Bb3", "D4"],
    filter: 720,
    tempo: 48,
    noise: "brown",
    defaultIntensity: 54,
    defaultMotion: 32,
    layers: ["harmony", "pulse", "texture"]
  },
  {
    id: "study",
    label: "Study Room",
    mood: "Clearer pad, quicker motion, pink-room air",
    mode: "focus",
    root: "D2",
    chord: ["D3", "A3", "C4", "E4"],
    filter: 1100,
    tempo: 62,
    noise: "pink",
    defaultIntensity: 48,
    defaultMotion: 46,
    layers: ["harmony", "pulse", "texture"]
  },
  {
    id: "calm",
    label: "Calm Signal",
    mood: "Warm lowpass drift with sparse melodic events",
    mode: "focus",
    root: "A1",
    chord: ["A2", "E3", "G3", "B3"],
    filter: 540,
    tempo: 42,
    noise: "brown",
    defaultIntensity: 42,
    defaultMotion: 24,
    layers: ["harmony", "pulse", "texture"]
  },
  {
    id: "night",
    label: "Night Code",
    mood: "Dark pad, narrow spectrum, soft glints",
    mode: "focus",
    root: "F2",
    chord: ["F3", "C4", "Eb4", "G4"],
    filter: 880,
    tempo: 54,
    noise: "pink",
    defaultIntensity: 46,
    defaultMotion: 38,
    layers: ["harmony", "pulse", "texture"]
  },
  {
    id: "recovery",
    label: "Recovery",
    mood: "Wide slow exhale, no sharp attacks",
    mode: "focus",
    root: "G1",
    chord: ["G2", "D3", "A3", "C4"],
    filter: 460,
    tempo: 38,
    noise: "brown",
    defaultIntensity: 34,
    defaultMotion: 16,
    layers: ["harmony", "texture"]
  },
  {
    id: "lofi",
    label: "Lofi Desk",
    mood: "Soft beat, vinyl dust, muted chords",
    mode: "lofi",
    root: "A1",
    chord: ["A2", "E3", "G3", "C4"],
    filter: 1800,
    tempo: 76,
    noise: "pink",
    defaultIntensity: 58,
    defaultMotion: 76,
    layers: ["harmony", "rhythm", "bass", "dust"]
  }
];

export const focusSoundPresets = soundScenes.filter((scene): scene is SoundScene & { id: FocusSoundPresetId } => scene.mode === "focus");

export const soundLayers: SoundLayerMeta[] = [
  { id: "harmony", label: "Harmony bed", description: "Long tonal bed and soft chord movement.", group: "focus" },
  { id: "pulse", label: "Focus pulse", description: "Low repeating pulse for pacing attention.", group: "focus" },
  { id: "texture", label: "Noise texture", description: "Filtered room tone, air and soft grain.", group: "texture" },
  { id: "rhythm", label: "Lofi rhythm", description: "Muted kick, snare and hat pattern.", group: "lofi" },
  { id: "bass", label: "Lofi bass", description: "Simple low bass movement under the beat.", group: "lofi" },
  { id: "dust", label: "Vinyl dust", description: "Band-passed vinyl-style noise layer.", group: "lofi" }
];

function clamp(value: number, min = 0, max = 100) {
  return Math.min(max, Math.max(min, value));
}

function levelToGain(value: number, max = 1) {
  return (clamp(value) / 100) * max;
}

function sceneById(sceneId: SoundSceneId) {
  return soundScenes.find((scene) => scene.id === sceneId) ?? soundScenes[0];
}

function disposeLater(items: Disposable[], delayMs: number) {
  window.setTimeout(() => {
    items.forEach((item) => item.dispose());
  }, delayMs);
}

function createLayerGain(levels: SoundLayerLevels, layerId: SoundLayerId, max = 1) {
  return new Tone.Gain(levelToGain(levels[layerId] ?? 72, max));
}

function makeFocusRuntime(scene: SoundScene, params: SoundEngineParams): SceneRuntime {
  Tone.Transport.bpm.rampTo(scene.tempo + params.motion * 0.18, 0.45);

  const limiter = new Tone.Limiter(-2).toDestination();
  const compressor = new Tone.Compressor({ threshold: -24, ratio: 3, attack: 0.03, release: 0.25 }).connect(limiter);
  const master = new Tone.Gain(0).connect(compressor);
  const reverb = new Tone.Reverb({ decay: scene.id === "recovery" ? 10 : 7.5, wet: 0.46 }).connect(master);
  const delay = new Tone.FeedbackDelay({ delayTime: scene.id === "calm" ? "4n." : "8n.", feedback: 0.23, wet: 0.2 }).connect(reverb);
  const filter = new Tone.Filter(scene.filter + params.intensity * 6, "lowpass").connect(delay);
  const autoPanner = new Tone.AutoPanner({ frequency: 0.018 + params.motion / 2200, depth: 0.24 }).connect(filter).start();

  const harmonyGain = createLayerGain(params.layers, "harmony", 0.92).connect(autoPanner);
  const pulseGain = createLayerGain(params.layers, "pulse", 0.42).connect(master);
  const textureGain = createLayerGain(params.layers, "texture", 0.55).connect(master);
  const noiseFilter = new Tone.Filter(scene.filter * 0.9, "lowpass").connect(textureGain);

  const pad = new Tone.PolySynth(Tone.FMSynth, {
    harmonicity: scene.id === "night" ? 0.34 : 0.5,
    modulationIndex: scene.id === "study" ? 1.55 : 1.15,
    oscillator: { type: "sine" },
    envelope: { attack: 3.2, decay: 0.2, sustain: 0.86, release: 5.4 },
    modulationEnvelope: { attack: 2, decay: 0.2, sustain: 0.5, release: 4 }
  }).connect(harmonyGain);

  const accent = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: "sine" },
    envelope: { attack: 0.08, decay: 0.18, sustain: 0.18, release: 1.4 }
  }).connect(harmonyGain);

  const pulse = new Tone.MembraneSynth({
    pitchDecay: 0.025,
    octaves: 2.4,
    envelope: { attack: 0.02, decay: 0.35, sustain: 0.02, release: 0.7 }
  }).connect(pulseGain);

  const noise = new Tone.Noise(scene.noise).connect(noiseFilter);
  noise.volume.value = -30 + params.intensity / 9;
  noise.start();

  const drone = new Tone.Oscillator({ frequency: scene.root, type: "sine", volume: -18 }).connect(harmonyGain);
  const air = new Tone.Oscillator({ frequency: scene.chord[1], type: "sine", volume: -24 }).connect(harmonyGain);
  drone.start();
  air.start();

  let chordStep = 0;
  let motifStep = 0;
  const chordLoop = new Tone.Loop((time) => {
    const rotated = [...scene.chord.slice(chordStep % scene.chord.length), ...scene.chord.slice(0, chordStep % scene.chord.length)];
    pad.triggerAttackRelease(rotated, scene.id === "recovery" ? "3m" : "2m", time, 0.3 + params.intensity / 360);
    chordStep += 1;
  }, scene.id === "recovery" ? "2m" : "1m");

  const motifLoop = new Tone.Loop((time) => {
    const density = scene.id === "calm" || scene.id === "recovery" ? 0.42 : 0.62;
    if (Math.random() < density + params.motion / 260) {
      const note = scene.chord[motifStep % scene.chord.length];
      accent.triggerAttackRelease(note, params.motion > 62 ? "8n" : "4n", time, 0.06 + params.intensity / 620);
    }
    motifStep += 1;
  }, params.motion > 58 ? "4n" : "2n");

  const pulseLoop = new Tone.Loop((time) => {
    if (scene.id === "recovery") return;
    const velocity = scene.id === "study" ? 0.18 : 0.12;
    pulse.triggerAttackRelease(scene.root, "16n", time, velocity + params.motion / 720);
  }, params.motion > 64 ? "2n" : "1m");

  chordLoop.start(0);
  motifLoop.start("2n");
  pulseLoop.start("1m");

  const disposables: Disposable[] = [
    chordLoop,
    motifLoop,
    pulseLoop,
    drone,
    air,
    pad,
    accent,
    pulse,
    noise,
    noiseFilter,
    textureGain,
    harmonyGain,
    pulseGain,
    autoPanner,
    filter,
    delay,
    reverb,
    master,
    compressor,
    limiter
  ];

  return {
    scene,
    master,
    layerGains: { harmony: harmonyGain, pulse: pulseGain, texture: textureGain },
    layerMax: { harmony: 0.92, pulse: 0.42, texture: 0.55 },
    setIntensity: (value) => {
      filter.frequency.rampTo(scene.filter + value * 6, 0.45);
      noise.volume.rampTo(-30 + value / 9, 0.45);
      master.gain.rampTo(0.38 + value / 250, 0.45);
    },
    setMotion: (value) => {
      Tone.Transport.bpm.rampTo(scene.tempo + value * 0.18, 0.45);
      autoPanner.frequency.rampTo(0.018 + value / 2200, 0.45);
    },
    fadeIn: (seconds = 1.2) => master.gain.rampTo(0.38 + params.intensity / 250, seconds),
    fadeOutAndDispose: (seconds = 0.7) => {
      master.gain.rampTo(0, seconds);
      disposeLater(disposables, seconds * 1000 + 120);
    }
  };
}

function makeLofiRuntime(scene: SoundScene, params: SoundEngineParams): SceneRuntime {
  Tone.Transport.bpm.rampTo(params.motion, 0.45);

  const limiter = new Tone.Limiter(-2).toDestination();
  const master = new Tone.Gain(0).connect(limiter);
  const filter = new Tone.Filter(scene.filter, "lowpass").connect(master);
  const chorus = new Tone.Chorus({ frequency: 0.32, delayTime: 3.8, depth: 0.42, wet: 0.25 }).connect(filter).start();
  const reverb = new Tone.Reverb({ decay: 3.2, wet: 0.22 }).connect(chorus);

  const harmonyGain = createLayerGain(params.layers, "harmony", 0.82).connect(reverb);
  const rhythmGain = createLayerGain(params.layers, "rhythm", 0.78).connect(master);
  const bassGain = createLayerGain(params.layers, "bass", 0.64).connect(master);
  const dustGain = createLayerGain(params.layers, "dust", 0.46).connect(master);
  const dustFilter = new Tone.Filter(1200, "bandpass").connect(dustGain);

  const pad = new Tone.PolySynth(Tone.Synth, {
    oscillator: { type: "triangle" },
    envelope: { attack: 0.8, decay: 0.15, sustain: 0.72, release: 1.6 }
  }).connect(harmonyGain);
  const bass = new Tone.MonoSynth({
    oscillator: { type: "sine" },
    envelope: { attack: 0.02, decay: 0.18, sustain: 0.2, release: 0.4 }
  }).connect(bassGain);
  const kick = new Tone.MembraneSynth({ pitchDecay: 0.04, octaves: 4, envelope: { attack: 0.001, decay: 0.28, sustain: 0.01, release: 0.4 } }).connect(rhythmGain);
  const snare = new Tone.NoiseSynth({ noise: { type: "pink" }, envelope: { attack: 0.001, decay: 0.08, sustain: 0 } }).connect(rhythmGain);
  const hat = new Tone.NoiseSynth({ noise: { type: "white" }, envelope: { attack: 0.001, decay: 0.025, sustain: 0 } }).connect(rhythmGain);
  const vinyl = new Tone.Noise("pink").connect(dustFilter);
  vinyl.volume.value = -36 + params.intensity / 4;
  vinyl.start();

  const roomTone = new Tone.Oscillator({ frequency: "A2", type: "sine", volume: -22 }).connect(harmonyGain);
  const lowHum = new Tone.Oscillator({ frequency: "A1", type: "sine", volume: -26 }).connect(bassGain);
  roomTone.start();
  lowHum.start();

  const chords = [
    ["A2", "E3", "G3", "C4"],
    ["F2", "C3", "E3", "A3"],
    ["C3", "G3", "B3", "E4"],
    ["G2", "D3", "F3", "B3"]
  ];
  const bassNotes = ["A1", "F1", "C2", "G1"];
  let step = 0;
  const loop = new Tone.Loop((time) => {
    const bar = Math.floor(step / 8) % chords.length;
    if (step % 8 === 0) pad.triggerAttackRelease(chords[bar], "2m", time, 0.3);
    if (step % 4 === 0) kick.triggerAttackRelease("C1", "8n", time, 0.82);
    if (step % 4 === 2) snare.triggerAttackRelease("16n", time, 0.36);
    if (step % 2 === 1) hat.triggerAttackRelease("32n", time, 0.12 + params.intensity / 900);
    if (step % 8 === 0 || step % 8 === 5) bass.triggerAttackRelease(bassNotes[bar], "8n", time, 0.32);
    step += 1;
  }, "8n");

  loop.start(0);

  const disposables: Disposable[] = [
    loop,
    roomTone,
    lowHum,
    pad,
    bass,
    kick,
    snare,
    hat,
    vinyl,
    dustFilter,
    dustGain,
    harmonyGain,
    rhythmGain,
    bassGain,
    chorus,
    reverb,
    filter,
    master,
    limiter
  ];

  return {
    scene,
    master,
    layerGains: { harmony: harmonyGain, rhythm: rhythmGain, bass: bassGain, dust: dustGain },
    layerMax: { harmony: 0.82, rhythm: 0.78, bass: 0.64, dust: 0.46 },
    setIntensity: (value) => {
      vinyl.volume.rampTo(-36 + value / 4, 0.45);
      filter.frequency.rampTo(1450 + value * 8, 0.45);
    },
    setMotion: (value) => {
      Tone.Transport.bpm.rampTo(value, 0.45);
    },
    fadeIn: (seconds = 1.0) => master.gain.rampTo(0.82, seconds),
    fadeOutAndDispose: (seconds = 0.7) => {
      master.gain.rampTo(0, seconds);
      disposeLater(disposables, seconds * 1000 + 120);
    }
  };
}

function makeRuntime(scene: SoundScene, params: SoundEngineParams) {
  return scene.mode === "lofi" ? makeLofiRuntime(scene, params) : makeFocusRuntime(scene, params);
}

type NativeRuntime = {
  scene: SoundScene;
  context: AudioContext;
  master: GainNode;
  layerGains: Partial<Record<SoundLayerId, GainNode>>;
  intervals: number[];
  nodes: Array<AudioNode & { stop?: (when?: number) => void }>;
  setIntensity: (value: number) => void;
  setMotion: (value: number) => void;
  dispose: (fadeSeconds?: number) => void;
};

let nativeContext: AudioContext | null = null;

function getNativeContext() {
  if (nativeContext) return nativeContext;
  const AudioCtor = window.AudioContext ?? (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) throw new Error("WebAudio is not available in this webview");
  nativeContext = new AudioCtor();
  return nativeContext;
}

function noteToHz(note: string) {
  const match = /^([A-G])([#b]?)(-?\d)$/.exec(note);
  if (!match) return 220;

  const semitones: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const accidental = match[2] === "#" ? 1 : match[2] === "b" ? -1 : 0;
  const midi = (Number(match[3]) + 1) * 12 + semitones[match[1]] + accidental;
  return 440 * 2 ** ((midi - 69) / 12);
}

function rampParam(param: AudioParam, value: number, seconds = 0.35) {
  const now = getNativeContext().currentTime;
  param.cancelScheduledValues(now);
  param.setTargetAtTime(value, now, Math.max(0.01, seconds / 3));
}

function makeNativeGain(context: AudioContext, value: number) {
  const gain = context.createGain();
  gain.gain.value = value;
  return gain;
}

function makeNativeNoise(context: AudioContext, seconds = 2) {
  const buffer = context.createBuffer(1, context.sampleRate * seconds, context.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let index = 0; index < data.length; index += 1) {
    last = last * 0.98 + (Math.random() * 2 - 1) * 0.02;
    data[index] = last * 3.5;
  }
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  return source;
}

function triggerNativeTone(context: AudioContext, destination: AudioNode, frequency: number, duration: number, gainValue: number, type: OscillatorType = "sine") {
  const osc = context.createOscillator();
  const gain = context.createGain();
  const now = context.currentTime;
  osc.type = type;
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(gainValue, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(now);
  osc.stop(now + duration + 0.03);
}

function triggerNativeNoise(context: AudioContext, destination: AudioNode, duration: number, gainValue: number) {
  const source = makeNativeNoise(context, 1);
  const gain = context.createGain();
  const now = context.currentTime;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(gainValue, now + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  source.connect(gain);
  gain.connect(destination);
  source.start(now);
  source.stop(now + duration + 0.02);
}

function makeNativeRuntime(scene: SoundScene, params: SoundEngineParams): NativeRuntime {
  const context = getNativeContext();
  const master = makeNativeGain(context, 0);
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -22;
  compressor.ratio.value = 2.5;
  master.connect(compressor);
  compressor.connect(context.destination);

  const layerGains: Partial<Record<SoundLayerId, GainNode>> = {};
  soundLayers.forEach(({ id: layer }) => {
    layerGains[layer] = makeNativeGain(context, levelToGain(params.layers[layer] ?? 72, scene.mode === "lofi" ? 0.82 : 0.7));
    layerGains[layer]?.connect(master);
  });

  const nodes: NativeRuntime["nodes"] = [master, compressor];
  const intervals: number[] = [];

  if (scene.mode === "focus") {
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = scene.filter + params.intensity * 8;
    filter.Q.value = 0.6;

    layerGains.harmony?.disconnect();
    layerGains.harmony?.connect(filter);
    filter.connect(master);
    nodes.push(filter);

    const root = context.createOscillator();
    const fifth = context.createOscillator();
    const rootGain = makeNativeGain(context, 0.16);
    const fifthGain = makeNativeGain(context, 0.08);
    root.type = "sine";
    fifth.type = "sine";
    root.frequency.value = noteToHz(scene.root);
    fifth.frequency.value = noteToHz(scene.chord[1]);
    root.connect(rootGain);
    fifth.connect(fifthGain);
    rootGain.connect(layerGains.harmony ?? master);
    fifthGain.connect(layerGains.harmony ?? master);
    root.start();
    fifth.start();
    nodes.push(root, fifth, rootGain, fifthGain);

    const noise = makeNativeNoise(context);
    const noiseFilter = context.createBiquadFilter();
    noiseFilter.type = "lowpass";
    noiseFilter.frequency.value = scene.filter * 0.85;
    const noiseGain = makeNativeGain(context, 0.06 + params.intensity / 1800);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(layerGains.texture ?? master);
    noise.start();
    nodes.push(noise, noiseFilter, noiseGain);

    let chordStep = 0;
    intervals.push(
      window.setInterval(() => {
        scene.chord.forEach((note, index) => {
          triggerNativeTone(context, layerGains.harmony ?? master, noteToHz(note), 5.5, 0.035 - index * 0.004, "sine");
        });
        chordStep += 1;
      }, scene.id === "recovery" ? 9500 : 7200)
    );
    intervals.push(
      window.setInterval(() => {
        const note = scene.chord[chordStep % scene.chord.length];
        triggerNativeTone(context, layerGains.harmony ?? master, noteToHz(note), 1.6, 0.035 + params.intensity / 4200, "triangle");
      }, Math.max(900, 2600 - params.motion * 18))
    );
    intervals.push(
      window.setInterval(() => {
        triggerNativeTone(context, layerGains.pulse ?? master, noteToHz(scene.root), 0.32, 0.09 + params.motion / 1800, "sine");
      }, Math.max(900, 3200 - params.motion * 16))
    );

    const lofiChords = [
      ["A2", "E3", "G3", "C4"],
      ["F2", "C3", "E3", "A3"],
      ["C3", "G3", "B3", "E4"],
      ["G2", "D3", "F3", "B3"]
    ];
    const bassNotes = ["A1", "F1", "C2", "G1"];
    let beatStep = 0;
    intervals.push(
      window.setInterval(() => {
        const bar = Math.floor(beatStep / 8) % lofiChords.length;
        if (beatStep % 8 === 0) {
          lofiChords[bar].forEach((note) => triggerNativeTone(context, layerGains.harmony ?? master, noteToHz(note), 3.2, 0.018, "triangle"));
        }
        if (beatStep % 4 === 0) triggerNativeTone(context, layerGains.rhythm ?? master, 62, 0.22, 0.32, "sine");
        if (beatStep % 4 === 2) triggerNativeNoise(context, layerGains.rhythm ?? master, 0.09, 0.1);
        if (beatStep % 2 === 1) triggerNativeNoise(context, layerGains.rhythm ?? master, 0.025, 0.03);
        if (beatStep % 8 === 0 || beatStep % 8 === 5) triggerNativeTone(context, layerGains.bass ?? master, noteToHz(bassNotes[bar]), 0.28, 0.14, "sine");
        beatStep += 1;
      }, (60_000 / Math.max(58, params.motion + 34)) / 2)
    );

    const dust = makeNativeNoise(context);
    const dustFilter = context.createBiquadFilter();
    dustFilter.type = "bandpass";
    dustFilter.frequency.value = 1200;
    const dustGain = makeNativeGain(context, 0.02 + params.intensity / 1800);
    dust.connect(dustFilter);
    dustFilter.connect(dustGain);
    dustGain.connect(layerGains.dust ?? master);
    dust.start();
    nodes.push(dust, dustFilter, dustGain);
  } else {
    const padFilter = context.createBiquadFilter();
    padFilter.type = "lowpass";
    padFilter.frequency.value = 1450 + params.intensity * 8;
    layerGains.harmony?.disconnect();
    layerGains.harmony?.connect(padFilter);
    padFilter.connect(master);
    nodes.push(padFilter);

    const room = context.createOscillator();
    const hum = context.createOscillator();
    room.type = "triangle";
    hum.type = "sine";
    room.frequency.value = noteToHz("A2");
    hum.frequency.value = noteToHz("A1");
    const roomGain = makeNativeGain(context, 0.09);
    const humGain = makeNativeGain(context, 0.08);
    room.connect(roomGain);
    hum.connect(humGain);
    roomGain.connect(layerGains.harmony ?? master);
    humGain.connect(layerGains.bass ?? master);
    room.start();
    hum.start();
    nodes.push(room, hum, roomGain, humGain);

    const dust = makeNativeNoise(context);
    const dustFilter = context.createBiquadFilter();
    dustFilter.type = "bandpass";
    dustFilter.frequency.value = 1200;
    const dustGain = makeNativeGain(context, 0.02 + params.intensity / 1400);
    dust.connect(dustFilter);
    dustFilter.connect(dustGain);
    dustGain.connect(layerGains.dust ?? master);
    dust.start();
    nodes.push(dust, dustFilter, dustGain);

    const chords = [
      ["A2", "E3", "G3", "C4"],
      ["F2", "C3", "E3", "A3"],
      ["C3", "G3", "B3", "E4"],
      ["G2", "D3", "F3", "B3"]
    ];
    const bassNotes = ["A1", "F1", "C2", "G1"];
    let step = 0;
    intervals.push(
      window.setInterval(() => {
        const bar = Math.floor(step / 8) % chords.length;
        if (step % 8 === 0) {
          chords[bar].forEach((note) => triggerNativeTone(context, layerGains.harmony ?? master, noteToHz(note), 3.2, 0.04, "triangle"));
        }
        if (step % 4 === 0) triggerNativeTone(context, layerGains.rhythm ?? master, 62, 0.22, 0.38, "sine");
        if (step % 4 === 2) triggerNativeNoise(context, layerGains.rhythm ?? master, 0.09, 0.12);
        if (step % 2 === 1) triggerNativeNoise(context, layerGains.rhythm ?? master, 0.025, 0.035);
        if (step % 8 === 0 || step % 8 === 5) triggerNativeTone(context, layerGains.bass ?? master, noteToHz(bassNotes[bar]), 0.28, 0.16, "sine");
        step += 1;
      }, (60_000 / params.motion) / 2)
    );
  }

  rampParam(master.gain, scene.mode === "lofi" ? 0.82 : 0.55 + params.intensity / 300, 0.2);

  return {
    scene,
    context,
    master,
    layerGains,
    intervals,
    nodes,
    setIntensity: (value) => {
      rampParam(master.gain, scene.mode === "lofi" ? 0.68 + value / 520 : 0.42 + value / 260, 0.35);
    },
    setMotion: () => undefined,
    dispose: (fadeSeconds = 0.45) => {
      rampParam(master.gain, 0.0001, fadeSeconds);
      window.setTimeout(() => {
        intervals.forEach((interval) => window.clearInterval(interval));
        nodes.forEach((node) => {
          try {
            node.stop?.();
          } catch {
            // already stopped
          }
          try {
            node.disconnect();
          } catch {
            // already disconnected
          }
        });
      }, fadeSeconds * 1000 + 80);
    }
  };
}

async function startNativeSoundScene(params: Partial<SoundEngineParams> & { sceneId: SoundSceneId }): Promise<RunningToneEngine> {
  const context = getNativeContext();
  if (context.state !== "running") await context.resume();

  let scene = sceneById(params.sceneId);
  let intensity = params.intensity ?? scene.defaultIntensity;
  let motion = params.motion ?? scene.defaultMotion;
  let layers: SoundLayerLevels = params.layers ?? {};
  let runtime = makeNativeRuntime(scene, { sceneId: scene.id, intensity, motion, layers });

  return {
    getSceneId: () => scene.id,
    crossfadeTo: async (sceneId, nextParams = {}) => {
      if (context.state !== "running") await context.resume();
      const previous = runtime;
      scene = sceneById(sceneId);
      intensity = nextParams.intensity ?? intensity ?? scene.defaultIntensity;
      motion = nextParams.motion ?? motion ?? scene.defaultMotion;
      layers = nextParams.layers ?? layers;
      runtime = makeNativeRuntime(scene, { sceneId: scene.id, intensity, motion, layers });
      previous.dispose(0.7);
    },
    setIntensity: (value) => {
      intensity = clamp(value);
      runtime.setIntensity(intensity);
    },
    setMotion: (value) => {
      motion = clamp(value, scene.mode === "lofi" ? 58 : 0, scene.mode === "lofi" ? 96 : 100);
      runtime.setMotion(motion);
    },
    setLayerVolume: (layerId, value) => {
      layers = { ...layers, [layerId]: clamp(value) };
      const max = scene.mode === "lofi" ? 0.82 : 0.7;
      const gain = runtime.layerGains[layerId];
      if (gain) rampParam(gain.gain, levelToGain(value, max), 0.25);
    },
    stop: () => {
      runtime.dispose(0.45);
    }
  };
}

export async function startSoundScene(params: Partial<SoundEngineParams> & { sceneId: SoundSceneId }): Promise<RunningToneEngine> {
  return startNativeSoundScene(params);

  await Tone.start();
  let scene = sceneById(params.sceneId);
  let intensity = params.intensity ?? scene.defaultIntensity;
  let motion = params.motion ?? scene.defaultMotion;
  let layers: SoundLayerLevels = params.layers ?? {};
  let runtime = makeRuntime(scene, { sceneId: scene.id, intensity, motion, layers });

  if (Tone.Transport.state !== "started") Tone.Transport.start();
  runtime.fadeIn();

  return {
    getSceneId: () => scene.id,
    crossfadeTo: async (sceneId, nextParams = {}) => {
      await Tone.start();
      const nextScene = sceneById(sceneId);
      const previous = runtime;
      scene = nextScene;
      intensity = nextParams.intensity ?? intensity ?? nextScene.defaultIntensity;
      motion = nextParams.motion ?? motion ?? nextScene.defaultMotion;
      layers = nextParams.layers ?? layers;
      runtime = makeRuntime(nextScene, { sceneId: nextScene.id, intensity, motion, layers });
      runtime.fadeIn(1.25);
      previous.fadeOutAndDispose(1.05);
      if (Tone.Transport.state !== "started") Tone.Transport.start();
    },
    setIntensity: (value) => {
      intensity = clamp(value);
      runtime.setIntensity(intensity);
    },
    setMotion: (value) => {
      motion = clamp(value, scene.mode === "lofi" ? 58 : 0, scene.mode === "lofi" ? 96 : 100);
      runtime.setMotion(motion);
    },
    setLayerVolume: (layerId, value) => {
      layers = { ...layers, [layerId]: clamp(value) };
      runtime.layerGains[layerId]?.gain.rampTo(levelToGain(value, runtime.layerMax[layerId] ?? 1), 0.35);
    },
    stop: () => {
      runtime.fadeOutAndDispose(0.55);
    }
  };
}

export async function startFocusSound(params: {
  presetId: FocusSoundPresetId;
  intensity: number;
  motion: number;
}): Promise<RunningToneEngine> {
  return startSoundScene({ sceneId: params.presetId, intensity: params.intensity, motion: params.motion });
}

export async function startLofiSound(params: { tempo: number; dust: number }): Promise<RunningToneEngine> {
  return startSoundScene({ sceneId: "lofi", intensity: params.dust, motion: params.tempo });
}
