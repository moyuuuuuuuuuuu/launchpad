window.avTest = (() => {
  const sessions = new Map(); let speakerPeak = 0;
  function gather(peer) {
    if (peer.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer=setTimeout(()=>reject(new Error('ICE timeout')),10000);
      peer.addEventListener('icegatheringstatechange',()=>{if(peer.iceGatheringState==='complete'){clearTimeout(timer);resolve();}});
    });
  }
  return {
    async offer(channel) {
      const s={peer:new RTCPeerConnection({iceServers:[]})};sessions.set(channel,s);
      if(channel==='microphone'){
        s.context=new AudioContext({sampleRate:48000});await s.context.resume();
        const oscillator=s.context.createOscillator(),gain=s.context.createGain(),destination=s.context.createMediaStreamDestination();
        gain.gain.value=.1;oscillator.frequency.value=440;oscillator.connect(gain).connect(destination);oscillator.start();s.stream=destination.stream;s.oscillator=oscillator;
        s.destination=destination;s.gain=gain;s.analyser=s.context.createAnalyser();
        const silent=s.context.createGain();silent.gain.value=0;gain.connect(s.analyser).connect(silent).connect(s.context.destination);s.silent=silent;
      }else if(channel==='camera'){
        const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;const ctx=canvas.getContext('2d');
        const paint=()=>{ctx.fillStyle='rgb(220,45,30)';ctx.fillRect(0,0,1280,720);};paint();s.timer=setInterval(paint,67);s.stream=canvas.captureStream(15);
      }else{
        s.peer.addTransceiver('audio',{direction:'recvonly'});
        s.peer.ontrack=async event=>{
          s.audio=document.createElement('audio');s.audio.muted=true;s.audio.srcObject=event.streams[0];await s.audio.play();
          s.context=new AudioContext({sampleRate:48000});await s.context.audioWorklet.addModule('../../desktop/av-pcm-worklet.js');await s.context.resume();
          const source=s.context.createMediaStreamSource(event.streams[0]);
          s.node=new AudioWorkletNode(s.context,'launchpad-pcm',{outputChannelCount:[2],processorOptions:{mode:'capture'}});
          s.node.port.onmessage=e=>{for(const sample of e.data)speakerPeak=Math.max(speakerPeak,Math.abs(sample));};source.connect(s.node).connect(s.context.destination);
        };
      }
      if(s.stream)for(const track of s.stream.getTracks())s.peer.addTrack(track,s.stream);
      await s.peer.setLocalDescription(await s.peer.createOffer());await gather(s.peer);return s.peer.localDescription.sdp;
    },
    async answer(channel,answer){await sessions.get(channel).peer.setRemoteDescription({type:'answer',sdp:answer});},
    speakerPeak:()=>speakerPeak,
    async debug(){const result={};for(const [key,s] of sessions){const stats=[];for(const report of (await s.peer.getStats()).values())if(['outbound-rtp','inbound-rtp','media-source'].includes(report.type))stats.push(report);let localPeak=0;if(s.analyser){const block=new Float32Array(s.analyser.fftSize);s.analyser.getFloatTimeDomainData(block);for(const sample of block)localPeak=Math.max(localPeak,Math.abs(sample));}result[key]={state:s.peer.connectionState,context:s.context?.state,time:s.context?.currentTime,localPeak,stats};}return result;},
    async close(){for(const s of sessions.values()){clearInterval(s.timer);s.audio?.pause();s.peer.close();s.stream?.getTracks().forEach(t=>t.stop());s.oscillator?.stop();await s.context?.close();}sessions.clear();}
  };
})();
