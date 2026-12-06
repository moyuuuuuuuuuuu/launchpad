import { Bonjour } from 'bonjour-service';
import os from 'node:os';
export const serviceType = 'launchpad';
export const privateIPv4 = value => typeof value === 'string' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.)/.test(value) && value.split('.').length === 4 && value.split('.').every(v => /^\d{1,3}$/.test(v) && +v <= 255);
const lanIPv4 = value => privateIPv4(value) && !value.startsWith('127.');
export function serviceComputer(service) {
  const txt = service.txt || {}, address = service.addresses?.find(lanIPv4);
  if (!address || !/^[a-f0-9]{24}$/.test(String(txt.id)) || !Number.isInteger(service.port) || service.port < 1 || service.port > 65535) return null;
  const scheme=txt.scheme === undefined ? 'http' : String(txt.scheme);
  if(!['http','https'].includes(scheme))return null;
  const unverifiedIdentity=scheme==='https'&&/^[A-Za-z0-9_-]{43}$/.test(String(txt.keyx||''))&&/^[A-Za-z0-9_-]{43}$/.test(String(txt.keyy||''))?{id:String(txt.id),publicKey:{kty:'EC',crv:'P-256',x:String(txt.keyx),y:String(txt.keyy)}}:undefined;
  return { id: String(txt.id), name: String(txt.name || service.name).slice(0,80), os: txt.os === 'mac' ? 'mac' : 'windows', version: String(txt.version || ''), address: scheme+'://' + address + ':' + service.port,...(unverifiedIdentity?{unverifiedIdentity}:{}) };
}
export function createDiscovery(info, port, onError = () => {}, dependencies = {}) {
  const BonjourClient = dependencies.Bonjour || Bonjour;
  const interfaces = dependencies.networkInterfaces || os.networkInterfaces;
  let closed = false, signature = '', channels = [];
  const localAddresses = () => [...new Set(Object.values(interfaces()).flat().filter(e => e && !e.internal && (e.family === 'IPv4' || e.family === 4) && lanIPv4(e.address)).map(e => e.address))].sort();
  function closeChannels() {
    for (const channel of channels) { channel.browser?.stop(); channel.bonjour?.destroy(); }
    channels = [];
  }
  function report() {
    // One failing virtual adapter must not hide an otherwise healthy LAN adapter.
    const failed = channels.filter(c => c.error);
    onError(channels.length && failed.length === channels.length ? '局域网发现不可用，请检查网络与 UDP 5353 防火墙规则' : '');
  }
  function advertise() {
    if (closed) return;
    const addresses = localAddresses(); signature = addresses.join(','); closeChannels();
    for (const address of addresses) {
      const channel = { found:new Map(), error:'' }; channels.push(channel);
      try {
        channel.bonjour = new BonjourClient({type:'udp4',interface:address,bind:'0.0.0.0',reuseAddr:true}, error => { channel.error = error.message; report(); });
        channel.bonjour.server?.mdns.on('error', error => {channel.error=error.message;report();});
        channel.bonjour.server?.mdns.on('warning', error => {channel.error=error.message;report();});
        // Windows hostnames often omit .local. Android NSD requires a resolvable mDNS target.
        // Each socket sends on its own adapter instead of relying on Windows' default multicast route.
        channel.service = channel.bonjour.publish({ name:'Launchpad-' + info.id, host:'launchpad-' + info.id + '.local', type:serviceType, port, probe:false, disableIPv6:true, txt:{id:info.id,name:info.name,os:info.os,version:info.version,scheme:info.transport?.scheme || 'http',...(info.transport?.scheme==='https'?{keyx:info.publicKey?.x || '',keyy:info.publicKey?.y || ''}:{}),addresses:signature.slice(0,220)} });
        channel.service.on('error', error => {channel.error = error.message; report();});
        channel.service.on('up', () => {channel.error = ''; report();});
        channel.browser = channel.bonjour.find({type:serviceType}, item => {const computer=serviceComputer(item);if(computer)channel.found.set(computer.id,computer);});
        channel.browser.on('down', item => {if(item.txt?.id)channel.found.delete(String(item.txt.id));});
      } catch(error) {channel.error=error.message;}
    }
    report();
  }
  advertise();
  const monitor = setInterval(() => { if (localAddresses().join(',') !== signature || channels.some(c => c.error)) advertise(); },10000); monitor.unref();
  return {
    list() {
      const address=localAddresses()[0];
      const own=address ? [{...info,address:(info.transport?.scheme || 'http')+'://' + address + ':' + port,...(info.transport?.scheme==='https'?{unverifiedIdentity:{id:info.id,publicKey:info.publicKey}}:{})}] : [];
      return [...new Map([...channels.flatMap(c=>[...c.found.values()]),...own].map(d=>[d.id,d])).values()];
    },
    refresh:advertise,
    close() {closed=true;clearInterval(monitor);closeChannels();}
  };
}
