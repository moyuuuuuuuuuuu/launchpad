(() => {
  'use strict';
  const channels = ['microphone', 'speaker', 'camera'];
  window.createLaunchpadAVTransport = ({ request, hosts, onState, onNeedsInstall, mediaDevices = navigator.mediaDevices, Peer = window.RTCPeerConnection, makeAudio = () => document.createElement('audio'), iceTimeout = 9000, heartbeatMs = 4000, installTimeout = 120000, installPollMs = 2000 }) => {
    const slots = Object.fromEntries(channels.map(c => [c, { generation: 0, signature: '', queue: Promise.resolve(), live: null }]));
    let closed = false;
    const publish = (channel, state, error = '') => onState(channel, { state, error });
    function stopLocal(live) {
      if (!live) return;
      live.stopped = true; clearInterval(live.heartbeat); live.abort.abort();
      live.stream?.getTracks().forEach(t => t.stop());
      live.peer?.close();
      if (live.audio) { live.audio.pause(); live.audio.srcObject = null; live.audio.remove(); }
    }
    async function release(live) {
      stopLocal(live);
      if (live?.id) await request('av/' + live.id, 'DELETE', undefined, live.host).catch(() => {});
    }
    function gather(peer, signal) {
      if (peer.iceGatheringState === 'complete') return Promise.resolve();
      return new Promise((resolve, reject) => {
        const done = error => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange', check); signal.removeEventListener('abort', abort); error ? reject(error) : resolve(); };
        const check = () => { if (peer.iceGatheringState === 'complete') done(); };
        const abort = () => done(new Error('连接已取消'));
        const timer = setTimeout(() => done(new Error('局域网音视频协商超时')), iceTimeout);
        peer.addEventListener('icegatheringstatechange', check); signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort(); else check();
      });
    }
    async function connect(channel, host, slot, generation) {
      const live = { host, abort: new AbortController(), stopped: false };
      slot.live = live;
      const stale = () => closed || slot.generation !== generation || live.stopped;
      try {
        const availability = await request('av', 'GET', undefined, host);
        let capability = availability.capabilities?.[channel];
        if (stale()) return;
        if (!capability?.available && capability?.installation?.canInstall && onNeedsInstall) {
          publish(channel, 'setup');
          const confirmed = await onNeedsInstall({ channel, host, signal: live.abort.signal });
          if (stale()) return;
          if (!confirmed) { publish(channel, 'cancelled'); await release(live); return; }
          publish(channel, 'installing');
          const installed = await request('av/install', 'POST', { channel, confirmed: true }, host);
          if (stale()) return;
          if (installed.status === 'cancelled') { publish(channel, 'cancelled'); await release(live); return; }
          const deadline = Date.now() + installTimeout;
          while (!stale()) {
            capability = (await request('av', 'GET', undefined, host)).capabilities?.[channel];
            if (capability?.available) break;
            if (capability?.installation?.state === 'cancelled') { publish(channel, 'cancelled'); await release(live); return; }
            if (['failed', 'restart'].includes(capability?.installation?.state)) throw new Error(capability.installation.message || '请在电脑完成安装后重新开启');
            if (Date.now() >= deadline) throw new Error('尚未检测到虚拟设备，请在电脑完成安装或重启后重新开启');
            await new Promise(resolve => {
              const finish = () => { clearTimeout(timer); live.abort.signal.removeEventListener('abort', finish); resolve(); };
              const timer = setTimeout(finish, installPollMs);
              live.abort.signal.addEventListener('abort', finish, { once: true });
              if (live.abort.signal.aborted) finish();
            });
          }
          if (stale()) return;
        }
        if (!capability?.available) throw new Error(capability?.reason || '电脑尚未准备好此音视频设备');
        publish(channel, 'connecting');
        if (!Peer) throw new Error('当前系统的 WebView 不支持 WebRTC，请更新系统 WebView');
        if (channel !== 'speaker') {
          if (!mediaDevices?.getUserMedia) throw new Error('当前页面不能采集麦克风或相机，请使用安装版或安全连接');
          live.stream = await mediaDevices.getUserMedia(channel === 'camera' ? { audio: false, video: { width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 }, frameRate: { ideal: 15, max: 30 }, facingMode: 'user' } } : { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
          if (stale()) return;
        }
        const peer = live.peer = new Peer({ iceServers: [], bundlePolicy: 'max-bundle' });
        peer.onconnectionstatechange = () => {
          if (stale()) return;
          if (peer.connectionState === 'connected') { publish(channel, 'connecting'); void live.check?.(); }
          if (peer.connectionState === 'failed') {
            publish(channel, 'error', '音视频网络连接失败，请重新开启此通道');
            void release(live);
          }
        };
        if (channel === 'speaker') {
          peer.addTransceiver('audio', { direction: 'recvonly' });
          peer.ontrack = event => {
            if (stale() || event.track.kind !== 'audio') return;
            const audio = live.audio = makeAudio(); audio.autoplay = true; audio.playsInline = true;
            audio.srcObject = event.streams[0] || new MediaStream([event.track]);
            Promise.resolve(audio.play()).catch(() => { if (!stale()) { publish(channel, 'error', '平板未允许播放声音，请重新开启扬声器'); void release(live); } });
          };
        } else {
          for (const track of live.stream.getTracks()) {
            peer.addTrack(track, live.stream);
            track.onended = () => { if (!stale()) { publish(channel, 'error', '采集已被系统停止，请重新开启'); void release(live); } };
          }
        }
        await peer.setLocalDescription(await peer.createOffer());
        await gather(peer, live.abort.signal);
        if (stale()) return;
        const session = await request('av', 'POST', { channels: [channel], offer: peer.localDescription.sdp }, host);
        live.id = session.id;
        if (stale()) return;
        await peer.setRemoteDescription({ type: 'answer', sdp: session.answer });
        let reading = false;
        live.check = async () => {
          if (reading || stale()) return; reading = true;
          try { const report=await request('av/' + live.id + '/heartbeat', 'POST', {}, host);if(!stale())publish(channel,report.state==='connected'&&peer.connectionState==='connected'?'connected':'connecting'); }
          catch (error) { if (!stale()) { publish(channel, 'error', error.message); await release(live); } }
          finally { reading = false; }
        };
        live.heartbeat = setInterval(live.check, heartbeatMs); await live.check();
      } catch (error) {
        if (!stale()) publish(channel, 'error', error.name === 'NotAllowedError' ? '未获得' + (channel === 'camera' ? '相机' : '麦克风') + '权限，请在系统设置中允许后重试' : error.message);
        await release(live);
      } finally {
        if (stale()) await release(live);
      }
    }
    function reconcile(prefs) {
      if (closed) return;
      for (const channel of channels) {
        const slot = slots[channel];
        const host = prefs[channel + 'Enabled'] ? hosts().find(h => h.id === prefs[channel + 'HostId']) : null;
        const signature = host ? JSON.stringify([host.id, host.address, host.token]) : '';
        if (slot.signature === signature) continue;
        slot.signature = signature;
        const generation = ++slot.generation, previous = slot.live;
        stopLocal(previous); slot.live = null;
        slot.queue = slot.queue.catch(() => {}).then(async () => {
          await release(previous);
          if (closed || generation !== slot.generation) return;
          if (!host) { publish(channel, 'off'); return; }
          await connect(channel, host, slot, generation);
        });
      }
    }
    return {
      reconcile,
      stop: () => { for (const channel of channels) { const slot = slots[channel]; slot.signature = ''; slot.generation++; const live = slot.live; slot.live = null; stopLocal(live); void release(live); publish(channel, 'off'); } },
      close: () => { closed = true; for (const slot of Object.values(slots)) { slot.generation++; stopLocal(slot.live); void release(slot.live); } },
    };
  };
})();
