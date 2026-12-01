import Foundation
import CoreMediaIO
import CoreMedia
import CoreVideo

private let duration = CMTime(value: 1, timescale: 15)

final class CameraStream: NSObject, CMIOExtensionStreamSource {
    var stream: CMIOExtensionStream!
    let descriptionFormat: CMVideoFormatDescription
    var formats: [CMIOExtensionStreamFormat]
    var availableProperties: Set<CMIOExtensionProperty> { [.streamActiveFormatIndex, .streamFrameDuration] }
    private var pool: CVPixelBufferPool?
    private var timer: DispatchSourceTimer?
    private var readers = 0
    private var frames: UnsafeMutableRawPointer?
    private let queue = DispatchQueue(label: "com.moyuu.launchpad.camera.frames", qos: .userInteractive)

    override init() {
        var description: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreate(allocator: kCFAllocatorDefault, codecType: kCVPixelFormatType_32BGRA, width: 1280, height: 720, extensions: nil, formatDescriptionOut: &description)
        descriptionFormat = description!
        formats = [CMIOExtensionStreamFormat(formatDescription: description!, maxFrameDuration: duration, minFrameDuration: duration, validFrameDurations: nil)]
        super.init()
        CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey: 1280, kCVPixelBufferHeightKey: 720, kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &pool)
        stream = CMIOExtensionStream(localizedName: "平板相机", streamID: UUID(uuidString: "51848533-2882-4F81-9A0E-1F3F6FCE7414")!, direction: .source, clockType: .hostTime, source: self)
    }
    func streamProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionStreamProperties {
        let result = CMIOExtensionStreamProperties(dictionary: [:]); result.activeFormatIndex = 0; result.frameDuration = duration; return result
    }
    func setStreamProperties(_ streamProperties: CMIOExtensionStreamProperties) throws {
        if let index = streamProperties.activeFormatIndex, index != 0 { throw NSError(domain: "LaunchpadCamera", code: 1) }
    }
    func authorizedToStartStream(for client: CMIOExtensionClient) -> Bool { true }
    func startStream() throws {
        queue.sync {
            readers += 1; guard timer == nil else { return }
            let source = DispatchSource.makeTimerSource(queue: queue)
            source.schedule(deadline: .now(), repeating: .nanoseconds(66_666_667), leeway: .milliseconds(2))
            source.setEventHandler { [weak self] in self?.sendFrame() }; timer = source; source.resume()
        }
    }
    func stopStream() throws {
        queue.sync {
            readers = max(0, readers - 1)
            if readers == 0 { timer?.cancel(); timer = nil; lpFrameClose(frames); frames = nil }
        }
    }
    private func sendFrame() {
        if frames == nil, let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: "group.com.moyuu.launchpad.camera")?.appendingPathComponent("camera-frames.bin") { frames = url.path.withCString { lpFrameOpen($0) } }
        guard let pool else { return }
        var image: CVPixelBuffer?
        guard CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &image) == kCVReturnSuccess, let image else { return }
        CVPixelBufferLockBaseAddress(image, [])
        if let base = CVPixelBufferGetBaseAddress(image) {
            let stride = CVPixelBufferGetBytesPerRow(image)
            if lpFrameRead(frames, base.assumingMemoryBound(to: UInt8.self), stride) == 0 { memset(base, 0, stride * 720) }
        }
        CVPixelBufferUnlockBaseAddress(image, [])
        let now = CMClockGetTime(CMClockGetHostTimeClock())
        var timing = CMSampleTimingInfo(duration: duration, presentationTimeStamp: now, decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        guard CMSampleBufferCreateForImageBuffer(allocator: kCFAllocatorDefault, imageBuffer: image, dataReady: true, makeDataReadyCallback: nil, refcon: nil, formatDescription: descriptionFormat, sampleTiming: &timing, sampleBufferOut: &sample) == noErr, let sample else { return }
        stream.send(sample, discontinuity: [], hostTimeInNanoseconds: UInt64(CMTimeGetSeconds(now) * 1_000_000_000))
    }
}
final class CameraDevice: NSObject, CMIOExtensionDeviceSource {
    var device: CMIOExtensionDevice!
    let source = CameraStream()
    var availableProperties: Set<CMIOExtensionProperty> { [.deviceTransportType, .deviceModel] }
    override init() {
        super.init()
        device = CMIOExtensionDevice(localizedName: "启动台 · 平板相机", deviceID: UUID(uuidString: "8ED78008-D6C0-46EC-AF78-0690AEE57135")!, legacyDeviceID: "com.moyuu.launchpad.av.camera", source: self)
        try! device.addStream(source.stream)
    }
    func deviceProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionDeviceProperties {
        let result = CMIOExtensionDeviceProperties(dictionary: [:]); result.transportType = 0x76697274; result.model = "Launchpad Tablet Camera"; return result
    }
    func setDeviceProperties(_ deviceProperties: CMIOExtensionDeviceProperties) throws {}
}
final class CameraProvider: NSObject, CMIOExtensionProviderSource {
    var provider: CMIOExtensionProvider!
    let source = CameraDevice()
    var availableProperties: Set<CMIOExtensionProperty> { [.providerManufacturer] }
    override init() { super.init(); provider = CMIOExtensionProvider(source: self, clientQueue: nil); try! provider.addDevice(source.device) }
    func connect(to client: CMIOExtensionClient) throws {}
    func disconnect(from client: CMIOExtensionClient) {}
    func providerProperties(forProperties properties: Set<CMIOExtensionProperty>) throws -> CMIOExtensionProviderProperties { let result = CMIOExtensionProviderProperties(dictionary: [:]); result.manufacturer = "启动台"; return result }
    func setProviderProperties(_ providerProperties: CMIOExtensionProviderProperties) throws {}
}
let source = CameraProvider()
CMIOExtensionProvider.startService(provider: source.provider)
dispatchMain()
