#!/bin/bash
# 把 index.html 的 APP_REF 写成指定提交号(默认 HEAD),页面代码/模型就会从 jsDelivr 的该提交加载。
# 注意:提交号必须是 GitHub 上真实存在的那个(从 PC 推送时用 PC 上的提交号)。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
REF=${1:-$(git rev-parse HEAD)}
sed -i -E "s/var APP_REF = \"[0-9a-f]*\";/var APP_REF = \"$REF\";/" index.html
grep -n 'var APP_REF' index.html
