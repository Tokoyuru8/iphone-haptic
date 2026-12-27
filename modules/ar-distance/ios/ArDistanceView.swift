import ARKit
import CoreImage
import ExpoModulesCore

// ARKit(LiDAR なし)で、スマホのカメラから前の物までの奥行きを出す(2026-12-24 研究室)
// 奥行き = カメラの向いている方向に沿った長さ(m)。3つの出し方を並べて、メジャーと比べる
//  pts:   写真の真ん中あたりの目印の点(直近2秒)。p20 は近い方から2割の所 = 手前の物
//  ray:   画面の真ん中から伸ばした線が、ARKit の推定した面に当たる所
//  plane: ARKit が見つけた縦の面(棚)。面の向きから角度も出す
final class ArDistanceView: ExpoView, ARSessionDelegate {
  let onUpdate = EventDispatcher()
  private let sceneView = ARSCNView()
  private let ciContext = CIContext()
  private var active = false
  private var lastSent: TimeInterval = 0
  private var seen: [UInt64: (p: simd_float3, t: TimeInterval)] = [:]

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = true
    sceneView.session.delegate = self
    sceneView.automaticallyUpdatesLighting = false
    sceneView.debugOptions = [ARSCNDebugOptions.showFeaturePoints]
    addSubview(sceneView)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    sceneView.frame = bounds
  }

  // 画面から外れたらカメラを放す(ほかのタブの GPT-Live がカメラを使えるように)
  override func willMove(toWindow newWindow: UIWindow?) {
    super.willMove(toWindow: newWindow)
    if newWindow == nil { setRunning(false) }
  }

  func setRunning(_ on: Bool) {
    if on == active { return }
    active = on
    seen.removeAll()
    lastSent = 0
    if !on {
      sceneView.session.pause()
      return
    }
    guard ARWorldTrackingConfiguration.isSupported else {
      onUpdate(["state": "error", "message": "この iPhone では ARKit が使えない"])
      return
    }
    let config = ARWorldTrackingConfiguration()
    config.planeDetection = [.vertical, .horizontal]
    config.worldAlignment = .gravity
    sceneView.session.run(config, options: [.resetTracking, .removeExistingAnchors])
  }

  func capture() -> [String: Any] {
    guard active, let frame = sceneView.session.currentFrame else { return [:] }
    let image = CIImage(cvPixelBuffer: frame.capturedImage).oriented(.right)
    let k = 1280.0 / max(image.extent.width, image.extent.height)
    let small = image.transformed(by: CGAffineTransform(scaleX: k, y: k))
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
      let data = ciContext.jpegRepresentation(of: small, colorSpace: space, options: [:]) else { return [:] }
    return ["b64": data.base64EncodedString(), "fRatio": fRatio(frame.camera),
      "aspect": Double(image.extent.height / image.extent.width)]
  }

  // 焦点の長さ ÷ 縦向きの写真の幅。奥行き = この値 × 物の幅 ÷ 写真の幅に占める割合
  private func fRatio(_ camera: ARCamera) -> Double {
    return Double(camera.intrinsics[1][1]) / Double(camera.imageResolution.height)
  }

  func session(_ session: ARSession, didUpdate frame: ARFrame) {
    let now = frame.timestamp
    guard active, bounds.width > 0, bounds.height > 0 else { return }
    if let cloud = frame.rawFeaturePoints {
      for (i, id) in cloud.identifiers.enumerated() { seen[id] = (cloud.points[i], now) }
    }
    if now - lastSent < 0.2 { return }
    lastSent = now
    seen = seen.filter { now - $0.value.t < 2 }

    let camera = frame.camera
    let m = camera.transform
    let pos = simd_make_float3(m.columns.3)
    let fwd = -simd_make_float3(m.columns.2)
    var out: [String: Any] = [
      "pos": [Double(pos.x), Double(pos.y), Double(pos.z)],
      "fwd": [Double(fwd.x), Double(fwd.y), Double(fwd.z)],
      "fRatio": fRatio(camera),
    ]
    switch camera.trackingState {
    case .normal: out["state"] = "normal"
    case .notAvailable: out["state"] = "none"
    case .limited(let reason):
      out["state"] = "limited"
      switch reason {
      case .initializing: out["reason"] = "initializing"
      case .excessiveMotion: out["reason"] = "excessiveMotion"
      case .insufficientFeatures: out["reason"] = "insufficientFeatures"
      case .relocalizing: out["reason"] = "relocalizing"
      @unknown default: out["reason"] = "unknown"
      }
    }

    // 真ん中あたり(縦横とも半分)の点
    let size = bounds.size
    var depths: [Double] = []
    for (_, v) in seen {
      let d = simd_dot(v.p - pos, fwd)
      if d < 0.05 || d > 5 { continue }
      let s = camera.projectPoint(v.p, orientation: .portrait, viewportSize: size)
      if s.x > size.width * 0.25, s.x < size.width * 0.75, s.y > size.height * 0.25, s.y < size.height * 0.75 {
        depths.append(Double(d))
      }
    }
    depths.sort()
    out["n"] = depths.count
    if depths.count >= 8 {
      func q(_ f: Double) -> Double { return depths[Int((Double(depths.count - 1) * f).rounded())] }
      out["p10"] = q(0.1)
      out["p20"] = q(0.2)
      out["p50"] = q(0.5)
      out["p80"] = q(0.8)
    }

    let center = CGPoint(x: size.width / 2, y: size.height / 2)
    if let query = sceneView.raycastQuery(from: center, allowing: .estimatedPlane, alignment: .any),
      let hit = session.raycast(query).first {
      out["ray"] = Double(simd_dot(simd_make_float3(hit.worldTransform.columns.3) - pos, fwd))
    }
    if let query = sceneView.raycastQuery(from: center, allowing: .existingPlaneInfinite, alignment: .vertical),
      let hit = session.raycast(query).first {
      out["plane"] = Double(simd_dot(simd_make_float3(hit.worldTransform.columns.3) - pos, fwd))
      // 面の向き(y 軸)とカメラの向きの、上から見た角度。0度 = 棚にまっすぐ
      var normal = simd_make_float3(hit.worldTransform.columns.1)
      if simd_dot(normal, fwd) > 0 { normal = -normal }
      let a = atan2(Double(-normal.x), Double(-normal.z))
      let b = atan2(Double(fwd.x), Double(fwd.z))
      var deg = (b - a) * 180 / Double.pi
      if deg > 180 { deg -= 360 }
      if deg < -180 { deg += 360 }
      out["planeDeg"] = deg
    }
    onUpdate(out)
  }

  func session(_ session: ARSession, didFailWithError error: Error) {
    onUpdate(["state": "error", "message": error.localizedDescription])
  }

  func sessionWasInterrupted(_ session: ARSession) {
    onUpdate(["state": "error", "message": "カメラが中断された"])
  }
}
