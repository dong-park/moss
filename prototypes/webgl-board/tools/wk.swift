// 맥 WKWebView 에서 자동 시험을 돌리고 웹·GPU 프로세스 메모리 최대치를 잰다.
// swiftc -O tools/wk.swift -o tools/wk && tools/wk <주소> [캡처.png]
import AppKit
import WebKit
let args = CommandLine.arguments
func mem(_ pid: pid_t) -> (now: Double, peak: Double) {
  var i = rusage_info_v4()
  let ok = withUnsafeMutablePointer(to: &i) { $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid, RUSAGE_INFO_V4, $0) } }
  return ok == 0 ? (Double(i.ri_phys_footprint) / 1048576, Double(i.ri_lifetime_max_phys_footprint) / 1048576) : (0, 0)
}
final class D: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
  var web: WKWebView!, win: NSWindow!
  func pid(_ k: String) -> pid_t { (web.value(forKey: k) as? NSNumber)?.int32Value ?? 0 }
  func start() {
    let c = WKWebViewConfiguration(); c.userContentController.add(self, name: "proto"); c.websiteDataStore = .nonPersistent()
    web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1180, height: 820), configuration: c); web.navigationDelegate = self
    win = NSWindow(contentRect: web.frame, styleMask: [.titled], backing: .buffered, defer: false); win.contentView = web; win.level = .floating; win.center(); win.orderFrontRegardless()
    web.load(URLRequest(url: URL(string: args[1])!))
    DispatchQueue.main.asyncAfter(deadline: .now() + 90) { print("시간 초과"); exit(1) }
  }
  // auto 가 없는 주소면 가까운 자리로 옮겨 그린 화면만 찍는다.
  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    guard !args[1].contains("auto=") else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { w.evaluateJavaScript("__proto.path(2500)") }
    DispatchQueue.main.asyncAfter(deadline: .now() + 6) { self.snap() }
  }
  func webViewWebContentProcessDidTerminate(_ w: WKWebView) { print("웹 프로세스가 죽었다"); exit(1) }
  func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
    let w = mem(pid("_webProcessIdentifier")), g = mem(pid("_gpuProcessIdentifier"))
    print("RESULT \(m.body)"); print(String(format: "MEM web 최대 %.0fMB 끝 %.0fMB | gpu 최대 %.0fMB 끝 %.0fMB", w.peak, w.now, g.peak, g.now)); print("보임 \(win.occlusionState.contains(.visible)) 배율 \(win.backingScaleFactor)")
    guard args.count > 2 else { exit(0) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { self.snap() }
  }
  func snap() {
    web.takeSnapshot(with: nil) { i, _ in
      if let t = i?.tiffRepresentation, let b = NSBitmapImageRep(data: t), let p = b.representation(using: .png, properties: [:]) { try? p.write(to: URL(fileURLWithPath: args[2])) }; exit(0) }
  }
}
let app = NSApplication.shared; app.setActivationPolicy(.accessory); let d = D(); d.start(); app.run()
