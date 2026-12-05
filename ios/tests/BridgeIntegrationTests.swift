import XCTest
import UIKit
import WebKit
@testable import Launchpad

@MainActor
final class BridgeIntegrationTests: XCTestCase {
    private func loadedWebView() async throws -> WKWebView {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let controller = try XCTUnwrap(scene.windows.first(where: { $0.isKeyWindow })?.rootViewController)
        controller.loadViewIfNeeded()
        let web = try XCTUnwrap(controller.view.subviews.compactMap { $0 as? WKWebView }.first)
        for _ in 0..<300 {
            if UIApplication.shared.applicationState == .active,
               (try? await web.evaluateJavaScript("document.readyState === 'complete' && typeof NativeTransport === 'object' && window.__launchpadIntegrationTesting === true")) as? Bool == true { return web }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw NSError(domain: "LaunchpadTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "Bundled interface did not boot"])
    }
    func testNativeBridgeFilesClipboardAndMedia() async throws {
        let web = try await loadedWebView()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let controller = try XCTUnwrap(scene.windows.first(where: { $0.isKeyWindow })?.rootViewController)
        _ = try await web.evaluateJavaScript("document.querySelector('.lp-theme').value='system'; LaunchpadNative.setTheme('dark'); true")
        for _ in 0..<30 {
            if controller.overrideUserInterfaceStyle == .unspecified { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertEqual(controller.overrideUserInterfaceStyle, .unspecified, "System theme must keep following OS appearance changes")
        _ = try await web.evaluateJavaScript("document.querySelector('.lp-theme').value='dark'; LaunchpadNative.setTheme('dark'); true")
        let result = try await web.callAsyncJavaScript("""
        const original = NativeTransport.resolve;
        const pending = new Map(); let seq = 0;
        NativeTransport.resolve = (id, value, error) => {
          const call = pending.get(id);
          if (!call) return original(id, value, error);
          pending.delete(id); clearTimeout(call.timer);
          error ? call.reject(new Error(error)) : call.resolve(value);
        };
        function rpc(method, ...args) {
          return new Promise((resolve, reject) => {
            const id = 'native-integration-' + (++seq);
            const timer = setTimeout(() => { pending.delete(id); reject(new Error('Native bridge timed out: '+method+' / '+String(args[0]||'')+' / '+document.visibilityState)); }, 30000);
            pending.set(id, { resolve, reject, timer });
            LaunchpadNative[method](id, ...args);
          });
        }
        let record;
        try {
          await rpc('writeLocalClipboard', '启动台 iOS 原生桥接测试');
          const clip = await rpc('readLocalClipboard');
          if (clip.text !== '启动台 iOS 原生桥接测试') throw new Error('Clipboard mismatch');
          const C = LaunchpadTransferCore, bytes = new TextEncoder().encode('iPhone + iPad');
          const sha256 = new C.Hash().update(bytes).digest();
          record = await rpc('shelf', 'begin', JSON.stringify({name:'integration.txt', size:bytes.length, sha256}));
          await rpc('shelf', 'append', JSON.stringify({id:record.id, offset:0, data:C.encode(bytes)}));
          const finished = await rpc('shelf', 'finish', JSON.stringify({id:record.id, sha256}));
          if (!finished.complete || finished.sha256 !== sha256) throw new Error('File integrity mismatch');
          const chunk = await rpc('shelf', 'chunk', JSON.stringify({id:record.id, offset:0}));
          if (new TextDecoder().decode(C.decode(chunk.data)) !== 'iPhone + iPad') throw new Error('File read mismatch');
          await LaunchpadMedia.put('screensaver', new Blob([bytes], {type:'video/mp4'}), 'integration.mp4');
          const media = await LaunchpadMedia.get('screensaver');
          if (media.name !== 'integration.mp4' || await media.blob.text() !== 'iPhone + iPad') throw new Error('Media mismatch');
          await LaunchpadMedia.remove('screensaver');
          return {platform:LaunchpadNative.platform, name:LaunchpadNative.deviceName, verified:true};
        } finally {
          if (record) await rpc('shelf','remove',JSON.stringify({id:record.id}));
          NativeTransport.resolve = original;
        }
        """, arguments: [:], in: nil, contentWorld: .page)
        let report = try XCTUnwrap(result as? [String:Any])
        XCTAssertEqual(report["platform"] as? String, "ios")
        XCTAssertEqual(report["name"] as? String, UIDevice.current.userInterfaceIdiom == .pad ? "iPad 启动台" : "iPhone 启动台")
        XCTAssertEqual(report["verified"] as? Bool, true)
    }
    func testSharedInterfaceFitsDevice() async throws {
        let web = try await loadedWebView()
        _ = try await web.evaluateJavaScript("document.querySelector('.lp-enterdemo')?.click()")
        try await Task.sleep(nanoseconds: 300_000_000)
        let metrics = try await web.evaluateJavaScript("""
        (() => {
          const row = document.querySelector('.lp-devicerow'), bounds = row.getBoundingClientRect();
          const contained = [...row.children].filter(e => e.getBoundingClientRect().height > 0).every(e => {
            const r = e.getBoundingClientRect(); return r.top >= bounds.top - 1 && r.bottom <= bounds.bottom + 1;
          });
          return {overflow:document.documentElement.scrollWidth>innerWidth+1,
            apps:document.querySelectorAll('.lp-app-shell').length, scenes:!!document.querySelector('.sf-home'),
            controls:document.querySelectorAll('[data-media-action]').length, deviceRowContained:contained,
            headingClear:document.querySelector('.lp-app-sectiontitle').getBoundingClientRect().top >= bounds.bottom};
        })()
        """)
        let report = try XCTUnwrap(metrics as? [String:Any])
        XCTAssertEqual(report["overflow"] as? Bool, false)
        XCTAssertGreaterThan(report["apps"] as? Int ?? 0, 0)
        XCTAssertEqual(report["scenes"] as? Bool, true)
        XCTAssertEqual(report["controls"] as? Int, 3)
        XCTAssertEqual(report["deviceRowContained"] as? Bool, true)
        XCTAssertEqual(report["headingClear"] as? Bool, true)
        let image = try await web.takeSnapshot(configuration: nil)
        let attachment = XCTAttachment(image: image)
        attachment.name = UIDevice.current.userInterfaceIdiom == .pad ? "iPad interface" : "iPhone interface"
        attachment.lifetime = .keepAlways; add(attachment)
    }
}
