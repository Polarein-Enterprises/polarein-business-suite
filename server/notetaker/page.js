/*
 * 7.3 MT-23: runs inside Meet's page, before Meet's own code. It only listens: every voice of the call is mixed into one
 * recording, and what tells who speaks and what is written goes to Node (meet.ts) through the binding `pbsNotetaker`.
 */
(() => {
  if (window.top !== window || window.__pbs) return;
  const emit = (type, data) => window.pbsNotetaker?.(JSON.stringify({ type, at: Date.now(), ...data }));
  const base64 = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  };
  const tracks = new Map(); // track id -> { track, receiver, source }
  let ctx, mix, meter, recorder;

  const plug = (t) => {
    if (!ctx || t.source || t.track.readyState === 'ended') return;
    const stream = new MediaStream([t.track]);
    // Chromium gives a remote track no sound in WebAudio unless an element plays it too.
    t.el = Object.assign(new Audio(), { srcObject: stream, muted: true });
    t.el.play().catch(() => undefined);
    t.source = ctx.createMediaStreamSource(stream);
    t.source.connect(mix);
  };
  const heard = (receiver) => {
    const track = receiver?.track;
    if (track?.kind !== 'audio' || tracks.has(track.id)) return;
    const t = { track, receiver };
    tracks.set(track.id, t);
    track.addEventListener('ended', () => {
      t.source?.disconnect();
      if (t.el) t.el.srcObject = null;
      tracks.delete(track.id);
    });
    plug(t);
  };
  // Meet decodes the voices itself (a worklet fed with the encoded frames) and plays them through its own AudioContext:
  // whatever it sends to the loudspeaker is sent into the recording as well.
  const outputs = new Set();
  const tap = (o) => {
    if (!ctx || o.source) return;
    o.source = ctx.createMediaStreamSource(o.stream);
    o.source.connect(mix);
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode && this.context !== ctx) {
      const copy = this.context.createMediaStreamDestination();
      connect.call(this, copy);
      const o = { stream: copy.stream, copy };
      outputs.add(o);
      tap(o);
    }
    return connect.call(this, to, ...rest);
  };
  // The frames say who is in them (contributing sources), which the receiver no longer does once they are taken out by hand.
  const voices = new Map(); // source id -> last time heard
  const encoded = RTCRtpReceiver.prototype.createEncodedStreams;
  if (encoded)
    RTCRtpReceiver.prototype.createEncodedStreams = function (...a) {
      const s = encoded.apply(this, a);
      if (this.track.kind !== 'audio') return s;
      const watch = new TransformStream({
        transform(frame, out) {
          try {
            const m = frame.getMetadata();
            if ((m.audioLevel ?? 1) > 0.003 && frame.data.byteLength > 12) for (const id of m.contributingSources ?? []) voices.set(id, Date.now());
          } catch {}
          out.enqueue(frame);
        },
      });
      return { readable: s.readable.pipeThrough(watch), writable: s.writable };
    };
  // Names and chat travel on Meet's own data channels.
  const listen = (channel) => {
    if (!['collections', 'meet_messages'].includes(channel.label)) return;
    channel.addEventListener('message', async (e) => {
      const b = e.data instanceof Blob ? await e.data.arrayBuffer() : e.data;
      if (typeof b !== 'string') emit('channel', { label: channel.label, data: base64(new Uint8Array(b)) });
    });
  };
  // Who was there before the notetaker comes in the answer to a request.
  const known = async (url, body) => /MeetingSpaceCollection|MeetingMessage/i.test(String(url)) && emit('channel', { label: String(url).split('/').pop().slice(0, 60), data: base64(new Uint8Array(await body())) });
  const nativeFetch = window.fetch;
  window.fetch = async function (...a) {
    const r = await nativeFetch.apply(this, a);
    known(r.url, () => r.clone().arrayBuffer()).catch(() => undefined);
    return r;
  };
  const load = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (...a) {
    this.addEventListener('load', () => known(this.responseURL, async () => (this.responseType === 'arraybuffer' ? this.response : new TextEncoder().encode(this.responseText)).slice(0)).catch(() => undefined));
    return load.apply(this, a);
  };
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(...a) {
      super(...a);
      window.__pbs.pcs.push(this);
      this.addEventListener('track', (e) => heard(e.receiver));
      this.addEventListener('datachannel', (e) => listen(e.channel));
    }
    createDataChannel(...a) {
      const c = super.createDataChannel(...a);
      listen(c);
      return c;
    }
  };

  const text = () => document.body?.innerText ?? '';
  const name = (e) => `${e.getAttribute('aria-label') ?? ''} ${e.innerText ?? ''}`.replace(/\s+/g, ' ').trim();
  const find = (re) => [...document.querySelectorAll('button,[role=button],[role=menuitem]')].find((e) => !e.disabled && e.getClientRects().length && re.test(name(e)));

  window.__pbs = {
    pcs: [],
    /** Where the middle of a button is, for a real click. */
    spot(source) {
      const e = find(new RegExp(source, 'i'));
      if (!e) return null;
      e.scrollIntoView({ block: 'center' });
      const r = e.getBoundingClientRect();
      const at = [r.x + r.width / 2, r.y + r.height / 2];
      return e.contains(document.elementFromPoint(...at)) ? at : null; // covered: the click would hit something else
    },
    look() {
      const t = text().replace(/\s+/g, ' ');
      const at = (re) => re.test(t);
      const people = [...document.querySelectorAll('[data-participant-id]')].map((e) => e.dataset.participantId);
      const count = Math.max(new Set(people).size, Number(find(/^People\b|^Show everyone|show everyone/i)?.innerText.match(/\d+/)?.[0] ?? 0));
      return {
        host: location.host,
        inCall: Boolean(find(/^Leave call/i)),
        waiting: at(/asking to be let in|asking to join|you'll join the call when|wait until a meeting host|waiting for the host/i),
        refused: at(/can.t join this (video )?call|your request to join|no one responded|denied your request|wasn.t allowed/i),
        over: at(/you.ve left the (meeting|call)|you left the (meeting|call)|(call|meeting) (has )?ended|you.ve been removed|you were removed/i),
        removed: at(/removed from the (meeting|call)|been removed/i),
        count,
        text: t.slice(0, 200),
      };
    },
    /** Starts the recording: one second at a time, straight to Node. */
    async record() {
      ctx = new AudioContext({ sampleRate: 48000 });
      await ctx.resume();
      const out = ctx.createMediaStreamDestination();
      out.channelCount = 1;
      mix = ctx.createGain();
      meter = ctx.createAnalyser();
      mix.connect(out);
      mix.connect(meter);
      tracks.forEach(plug);
      outputs.forEach(tap);
      recorder = new MediaRecorder(out.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
      let queue = Promise.resolve();
      recorder.ondataavailable = (e) => (queue = queue.then(async () => emit('sound', { sec: ctx.currentTime, data: base64(new Uint8Array(await e.data.arrayBuffer())) })));
      recorder.onstart = () => emit('started', {});
      recorder.start(1000);
      const wave = new Float32Array(meter.fftSize);
      setInterval(() => {
        // Which voices sound right now: Meet's server names the contributors of every mixed channel.
        const on = [];
        for (const { receiver } of tracks.values()) for (const s of receiver.getContributingSources?.() ?? []) if ((s.audioLevel ?? 0) > 0.01 && performance.timeOrigin + performance.now() - s.timestamp < 500) on.push(s.source);
        for (const [id, at] of voices) if (Date.now() - at < 400 && !on.includes(id)) on.push(id);
        meter.getFloatTimeDomainData(wave);
        const loud = wave.some((x) => Math.abs(x) > 0.003);
        if (on.length || loud) emit('voice', { on, loud });
      }, 250);
      return tracks.size;
    },
    async stop() {
      if (recorder?.state !== 'recording') return;
      await new Promise((r) => ((recorder.onstop = r), recorder.stop()));
      await new Promise((r) => setTimeout(r, 200));
    },
    debug: () => ({ outputs: [...outputs].map((o) => o.copy.context.state), ctx: ctx?.state, voices: [...voices], tracks: [...tracks.values()].map((t) => t.track.muted) }),
  };
})();
