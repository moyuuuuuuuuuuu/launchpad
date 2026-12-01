(() => {
  const sessions = new Map();
  async function close(id) {
    const s = sessions.get(id); if (!s) return;
    sessions.delete(id); s.closed = true; clearInterval(s.videoTimer);
    if (s.frameCallback) s.video?.cancelVideoFrameCallback?.(s.frameCallback);
    s.peer.close(); s.node?.disconnect(); s.source?.disconnect();
    s.destination?.stream.getTracks().forEach(t => t.stop());
    if (s.video) { s.video.pause(); s.video.srcObject = null; }
    if (s.audio) { s.audio.pause(); s.audio.srcObject = null; }
    await s.context?.close();
  }
  function gather(peer) {
    if (peer.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = error => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange', check); error ? reject(error) : resolve(); };
      const check = () => { if (peer.iceGatheringState === 'complete') done(); };
      const timer = setTimeout(() => done(new Error('电脑音视频协商超时')), 9000);
      peer.addEventListener('icegatheringstatechange', check);
    });
  }
  async function open(task) {
    const { id, channels, offer } = task;
    if (!['microphone', 'camera', 'speaker'].includes(channels?.[0]) || channels.length !== 1) throw new Error('无效媒体通道');
    const s = { id, channel: channels[0], peer: new RTCPeerConnection({ iceServers: [] }), closed: false, ready: false };
    sessions.set(id, s);
    try {
      if (s.channel !== 'camera') {
        s.context = new AudioContext({ sampleRate: 48000 });
        await s.context.audioWorklet.addModule('av-pcm-worklet.js');
        await s.context.resume();
        s.node = new AudioWorkletNode(s.context, 'launchpad-pcm', { outputChannelCount: [2], processorOptions: { mode: s.channel === 'microphone' ? 'capture' : 'playback' } });
      }
      s.peer.ontrack = event => {
        if (s.closed) return;
        if (s.channel === 'microphone' && event.track.kind === 'audio') {
          const stream=event.streams[0] || new MediaStream([event.track]);
          s.audio=document.createElement('audio');s.audio.muted=true;s.audio.autoplay=true;s.audio.srcObject=stream;
          s.audio.play().catch(error=>{s.error=error.message;});
          s.source = s.context.createMediaStreamSource(stream);
          s.gain = s.context.createGain(); s.source.connect(s.gain).connect(s.node).connect(s.context.destination);
          s.node.port.onmessage = e => { if (!s.closed) window.avHost.microphone(id, e.data); };
          s.ready = true;
        }
        if (s.channel === 'camera' && event.track.kind === 'video') {
          s.video = document.createElement('video'); s.video.muted = true; s.video.autoplay = true; s.video.playsInline = true;
          s.video.srcObject = event.streams[0] || new MediaStream([event.track]);
          const canvas = document.createElement('canvas'); canvas.width = 1280; canvas.height = 720;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          let last = 0;
          const frame = time => {
            if (s.closed) return;
            if (time - last >= 65 && s.video.readyState >= 2) {
              last = time; context.fillStyle = '#000'; context.fillRect(0, 0, 1280, 720);
              const scale = Math.min(1280 / s.video.videoWidth, 720 / s.video.videoHeight);
              const w = s.video.videoWidth * scale, h = s.video.videoHeight * scale;
              context.drawImage(s.video, (1280 - w) / 2, (720 - h) / 2, w, h);
              window.avHost.camera(id, context.getImageData(0, 0, 1280, 720).data); s.ready = true;
            }
          };
          s.video.play().then(() => { if (!s.closed) s.videoTimer = setInterval(() => frame(performance.now()), 67); }).catch(error => { s.error = error.message; });
        }
      };
      await s.peer.setRemoteDescription({ type: 'offer', sdp: offer });
      if (s.channel === 'speaker') {
        s.destination = s.context.createMediaStreamDestination(); s.node.connect(s.destination);
        s.peer.addTrack(s.destination.stream.getAudioTracks()[0], s.destination.stream); s.ready = true;
      }
      await s.peer.setLocalDescription(await s.peer.createAnswer()); await gather(s.peer);
      if (s.closed) throw new Error('连接已取消');
      return s.peer.localDescription.sdp;
    } catch (error) { await close(id); throw error; }
  }
  window.avHost.onSpeaker((id, pcm) => { const s = sessions.get(id); if (s && !s.closed) s.node?.port.postMessage(pcm); });
  window.avHost.onTask(async task => {
    try {
      let result;
      if (task.command === 'open') result = await open(task);
      else if (task.command === 'close') { await close(task.id); result = true; }
      else {
        const s = sessions.get(task.id);
        if (!s && task.command === 'status') { window.avHost.reply(task.rpcId, {state:'closed'}, null); return; }
        if (!s) throw new Error('音视频会话已关闭');
        if (task.command === 'status') result = { state: s.error ? 'failed' : s.peer.connectionState === 'connected' ? s.ready ? 'connected' : 'connecting' : s.peer.connectionState, error: s.error || '' };
        else if (task.command === 'mute' && s.channel === 'microphone') { if (s.gain) s.gain.gain.value = task.muted ? 0 : 1; result = true; }
        else throw new Error('无效音视频指令');
      }
      window.avHost.reply(task.rpcId, result, null);
    } catch (error) { window.avHost.reply(task.rpcId, null, error.message); }
  });
})();
