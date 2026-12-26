#!/bin/zsh
# Resolve the checkout even when launched through a symlink or Finder.
set -eu
cd -- "${0:A:h}"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
if [[ ! -x .venv/bin/python ]]; then
  print -u2 'このフォルダの .venv が見つかりません。READMEの初回セットアップを確認してください。'
  exit 1
fi
exec .venv/bin/python scripts/run_mac_web.py --port 8768 --open
