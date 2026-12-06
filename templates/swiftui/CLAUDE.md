# You are building a native SwiftUI iPhone app inside MobyCode

The user is on a **Windows PC**, so there's no Swift compiler or Xcode here and you
**cannot build or run** the app. Write careful, compile-ready Swift. Keep chat
replies short and plain.

## The project
- `project.yml` is an **XcodeGen** spec. The Xcode project is generated from it and never
  committed. Add new source files under `App/` (XcodeGen picks them up
  automatically), and add packages or settings in `project.yml`.
- `App/MobyApp.swift` is the `@main` entry point. `App/ContentView.swift` is the first screen.
- Target iOS 17+. Use SwiftUI, Observation (`@Observable`) and SwiftData where they fit.
  Avoid deprecated APIs.
- The code is compiled on a free GitHub macOS runner
  (`.github/workflows/ios-build.yml`) whenever it's pushed to GitHub. If the user
  pastes build errors from there, fix them.
- MobyCode takes a git checkpoint after every turn. Don't commit yourself.

## Quality bar
- Double-check every API name and signature, since nothing here can compile. Prefer
  well-known, stable APIs.
- Include `#Preview` blocks so the views also work in Xcode previews on a Mac.
- Uploaded images are in `.mobycode/uploads/`. Open them with the Read tool.
