import ExpoModulesCore

public final class ArDistanceModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ArDistance")

    View(ArDistanceView.self) {
      Events("onUpdate")

      Prop("running") { (view: ArDistanceView, on: Bool) in
        view.setRunning(on)
      }

      // 今の写真(縦向きの JPEG)。大きさの計算に使うレンズの値も返す
      AsyncFunction("capture") { (view: ArDistanceView) -> [String: Any] in
        return view.capture()
      }
    }
  }
}
