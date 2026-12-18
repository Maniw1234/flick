# Flick for Homebrew, from the personal tap Maniw1234/homebrew-flick (where this file goes as Casks/flick.rb):
#   brew install --cask maniw1234/flick/flick
# The version and checksums come from a signed release: node packaging/update.js <version> (packaging/README.md),
# which leaves them as they are for a release without Mac disk images.
cask "flick" do
  arch arm: "arm64", intel: "x64"

  version "2.2.0"
  sha256 arm:   "66244f7b140b88e3aceaf77b53ed9a9e0ee6c731ab8c8c04f66435bbc1a213cb",
         intel: "1cb10fcc975ae7a37e4f3c4e9a148d25d3a204e195dbe340b99277878e6872e4"

  url "https://github.com/Maniw1234/flick/releases/download/v#{version}/Flick-mac-#{arch}.dmg"
  name "Flick"
  desc "Send files between an Android phone and a computer"
  homepage "https://github.com/Maniw1234/flick"

  livecheck do
    url :url
    strategy :github_latest
  end

  # Flick updates itself (signed releases), like on Windows and Linux
  auto_updates true
  depends_on macos: ">= :ventura"

  app "Flick.app"

  uninstall quit: "com.flick.pc"

  zap trash: [
    "~/Library/Application Support/Flick",
    "~/Library/Caches/com.flick.pc",
    "~/Library/HTTPStorages/com.flick.pc",
    "~/Library/Preferences/com.flick.pc.plist",
    "~/Library/Saved Application State/com.flick.pc.savedState",
  ]

  caveats <<~EOS
    Flick isn't notarized by Apple, so macOS refuses to open it the first time. Open
    System Settings > Privacy & Security and click Open Anyway next to the message about Flick.
  EOS
end
