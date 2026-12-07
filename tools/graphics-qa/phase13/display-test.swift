// Run one headed Chrome trace at 60 Hz, then restore the original display mode.
// Usage: swift display-test.swift /absolute/path/to/node presentation.cjs URL headed High output-name
import CoreGraphics
import Foundation

enum TestError: Error { case noMode, unableToSwitch, failedTrace(Int32), unableToRestore }
func trace() throws {
    let display = CGMainDisplayID()
    guard let original = CGDisplayCopyDisplayMode(display),
          let modes = CGDisplayCopyAllDisplayModes(display, nil) as? [CGDisplayMode],
          let sixty = modes.first(where: {
              $0.width == original.width && $0.height == original.height &&
              abs($0.refreshRate - 60) < 0.1 && $0.isUsableForDesktopGUI()
          }) else { throw TestError.noMode }
    guard CommandLine.arguments.count >= 3 else { throw TestError.noMode }
    print("Original mode", original.ioDisplayModeID, original.pixelWidth, original.pixelHeight, original.refreshRate)
    guard CGDisplaySetDisplayMode(display, sixty, nil) == .success else { throw TestError.unableToSwitch }
    // Give WindowServer and the display link time to renegotiate their mode before Chrome starts.
    Thread.sleep(forTimeInterval: 5)
    var traceResult: Result<Void, Error> = .success(())
    do {
        guard let active = CGDisplayCopyDisplayMode(display), abs(active.refreshRate-60) < 0.1 else { throw TestError.unableToSwitch }
        print("Trace mode", active.ioDisplayModeID, active.pixelWidth, active.pixelHeight, active.refreshRate)
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: CommandLine.arguments[1])
        proc.arguments = Array(CommandLine.arguments.dropFirst(2))
        try proc.run()
        proc.waitUntilExit()
        if proc.terminationStatus != 0 { throw TestError.failedTrace(proc.terminationStatus) }
    } catch { traceResult = .failure(error) }
    guard CGDisplaySetDisplayMode(display, original, nil) == .success,
          CGDisplayCopyDisplayMode(display)?.ioDisplayModeID == original.ioDisplayModeID else { throw TestError.unableToRestore }
    print("Restored mode", original.ioDisplayModeID)
    try traceResult.get()
}
do { try trace() } catch { fputs("Display test: \(error)\n", stderr); exit(1) }
