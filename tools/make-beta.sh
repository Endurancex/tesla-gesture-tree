#!/bin/bash
# 从指定分支(默认 worker-inference)生成 beta/ 目录:车机访问 <站点>/beta/ 测试新版本,不影响根目录的正式版。
# vendor/models/assets 不复制,改为引用根目录的同一份(模型缓存也与正式版共用,不会重复下载)。
set -euo pipefail
BR=${1:-worker-inference}
cd "$(git rev-parse --show-toplevel)"
rm -rf beta && mkdir -p beta/src
git show "$BR:index.html" | sed -e 's#"\./vendor/#"../vendor/#g' -e 's#+ APP_REF + "/"#+ APP_REF + "/beta/"#' > beta/index.html
for f in $(git ls-tree --name-only "$BR" src/); do
  git show "$BR:$f" | sed -e 's#"\.\./vendor/#"../../vendor/#g' -e 's#"\.\./models/#"../../models/#g' -e 's#"\.\./assets/#"../../assets/#g' > "beta/$f"
done
sed -i -E 's#(const APP_VERSION = "[^"]*)";#\1-beta";#' beta/src/main.js
echo "beta/ 已从 $BR($(git rev-parse --short "$BR"))生成"
