import { Bonjour } from 'bonjour-service';
import os from 'node:os';
export const serviceType = 'launchpad';
export const privateIPv4 = value => typeof value === 'string' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|127\.)/.test(value) && value.split('.').length === 4 && value.split('.').every(v => /^\d{1,3}$/.test(v) && +v <= 255);
export function serviceComputer(service) {
  const txt = service.txt || {}, address = service.addresses?.find(privateIPv4);
  if (!address || !/^[a-f0-9]{24}$/.test(String(txt.id)) || !Number.isInteger(service.port) || service.port < 1 || service.port > 65535) return null;
  return { id: String(txt.id), name: String(txt.name || service.name).slice(0,80), os: txt.os === 'mac' ? 'mac' : 'windows', version: String(txt.version || ''), address: 'http://' + address + ':' + service.port };
}
export function createDiscovery(info, port, onError = () => {}) {
  let bonjour, service;
  let closed = false, signature = '';
  const found = new Map();
  const localAddresses = () => [...new Set(Object.values(os.networkInterfaces()).flat().filter(e => e && !e.internal && e.family === 'IPv4' && privateIPv4(e.address)).map(e => e.address))];
  function advertise() {
    if (closed) return;
    const addresses = localAddresses(); signature = addresses.join(',');
    service?.stop(); bonjour?.destroy();
    try {
    bonjour = new Bonjour({}, error => onError(error.message));
    service = bonjour.publish({ name: 'Launchpad-' + info.id, type: serviceType, port, disableIPv6: true, txt: { id: info.id, name: info.name, os: info.os, version: info.version, addresses: signature.slice(0,220) } });
    service.on('error', error => onError(error.message));
    service.on('up', () => onError(''));
    const browser = bonjour.find({ type: serviceType }, item => { const computer = serviceComputer(item); if (computer) found.set(computer.id, computer); });
    browser.on('down', item => { if (item.txt?.id) found.delete(String(item.txt.id)); });
    } catch (error) { onError(error.message); }
  }
  advertise();
  const monitor = setInterval(() => { if (localAddresses().join(',') !== signature) { found.clear(); advertise(); } },10000); monitor.unref();
  return {
    list() {
      const ownAddress = Object.values(os.networkInterfaces()).flat().find(e => e && !e.internal && e.family === 'IPv4' && privateIPv4(e.address));
      const own = ownAddress ? [{ ...info, address: 'http://' + ownAddress.address + ':' + port }] : [];
      return [...new Map([...found.values(), ...own].map(d => [d.id, d])).values()];
    },
    close() { closed = true; clearInterval(monitor); service?.stop(); bonjour?.destroy(); }
  };
}
