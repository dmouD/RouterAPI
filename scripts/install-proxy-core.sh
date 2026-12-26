#!/usr/bin/env bash
set -euo pipefail

# 可选的非 Docker 代理核心安装脚本：
# 仅安装到独立目录 /opt/routerapi-proxy/bin/，不会覆盖或修改系统已有代理（v2rayA/mihomo/clash）。
# 用法：
#   ./scripts/install-proxy-core.sh --proxy-core=sing-box
#   ./scripts/install-proxy-core.sh --proxy-core=mihomo
#   ./scripts/install-proxy-core.sh --proxy-core=none

CORE="none"
DEST_DIR="${ROUTER_PROXY_INSTALL_DIR:-/opt/routerapi-proxy/bin}"
SING_BOX_VERSION="1.14.11"
MIHOMO_VERSION="v1.19.36"

for arg in "$@"; do
  case "$arg" in
    --proxy-core=*) CORE="${arg#*=}" ;;
    --dest=*) DEST_DIR="${arg#*=}" ;;
    -h|--help)
      echo "用法: $0 --proxy-core=sing-box|mihomo|none [--dest=/opt/routerapi-proxy/bin]"
      exit 0
      ;;
    *)
      echo "未知参数: $arg" >&2
      exit 1
      ;;
  esac
done

if [[ "$CORE" == "none" ]]; then
  echo "已跳过代理核心安装（继续使用模式 1 SOCKS5H）。"
  exit 0
fi

if [[ "$CORE" != "sing-box" && "$CORE" != "mihomo" ]]; then
  echo "不支持的核心类型: $CORE（仅支持 sing-box、mihomo 或 none）" >&2
  exit 1
fi

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) ARCH="amd64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *)
    echo "暂不支持的架构: $ARCH" >&2
    exit 1
    ;;
esac

mkdir -p "$DEST_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

if [[ "$CORE" == "sing-box" ]]; then
  ARCHIVE="sing-box-${SING_BOX_VERSION}-linux-${ARCH}.tar.gz"
  BASE_URL="https://github.com/SagerNet/sing-box/releases/download/v${SING_BOX_VERSION}"
  echo "正在下载 sing-box v${SING_BOX_VERSION} (${ARCH}) ..."
  curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "$TMP_DIR/$ARCHIVE"
  # 支持通过环境变量传入已验收 SHA-256，未传入时自动下载官方 checksums 文件并核验。
  if [[ -n "${SING_BOX_SHA256:-}" ]]; then
    echo "${SING_BOX_SHA256}  $TMP_DIR/$ARCHIVE" | sha256sum -c -
  elif curl -fsSL "${BASE_URL}/checksums.txt" -o "$TMP_DIR/checksums.txt" 2>/dev/null; then
    EXPECTED="$(grep " ${ARCHIVE}\$" "$TMP_DIR/checksums.txt" | awk '{print $1}' | head -n 1)"
    if [[ -z "$EXPECTED" ]]; then
      echo "未在官方 checksums.txt 中找到 ${ARCHIVE} 的校验和" >&2
      exit 1
    fi
    echo "${EXPECTED}  $TMP_DIR/$ARCHIVE" | sha256sum -c -
  else
    echo "无法获取校验和，请设置 SING_BOX_SHA256 后重试" >&2
    exit 1
  fi
  tar -xzf "$TMP_DIR/$ARCHIVE" -C "$TMP_DIR"
  RAW="$TMP_DIR/sing-box-${SING_BOX_VERSION}-linux-${ARCH}/sing-box"
  chmod 0755 "$RAW"
  "$RAW" version >/dev/null
  TARGET="$DEST_DIR/sing-box"
  if [[ -f "$TARGET" ]]; then
    cp "$TARGET" "${TARGET}.bak.$(date +%Y%m%d%H%M%S)"
  fi
  STAGED="$(mktemp "$DEST_DIR/.sing-box.XXXXXX")"
  cp "$RAW" "$STAGED"
  chmod 0755 "$STAGED"
  mv -f "$STAGED" "$TARGET"
  echo "安装完成: $TARGET"
  echo "在环境配置中加入:"
  echo "  ROUTER_PROXY_CORE_MODE=local"
  echo "  ROUTER_PROXY_CORE_TYPE=sing-box"
  echo "  ROUTER_PROXY_CORE_BIN=$TARGET"
else
  if [[ "$ARCH" == "amd64" ]]; then
    ARCHIVE="mihomo-linux-amd64-compatible-${MIHOMO_VERSION}.gz"
  else
    ARCHIVE="mihomo-linux-arm64-${MIHOMO_VERSION}.gz"
  fi
  BASE_URL="https://github.com/MetaCubeX/mihomo/releases/download/${MIHOMO_VERSION}"
  echo "正在下载 mihomo ${MIHOMO_VERSION} (${ARCH}) ..."
  curl -fsSL "${BASE_URL}/${ARCHIVE}" -o "$TMP_DIR/$ARCHIVE"
  if [[ -n "${MIHOMO_SHA256:-}" ]]; then
    echo "${MIHOMO_SHA256}  $TMP_DIR/$ARCHIVE" | sha256sum -c -
  else
    echo "提示：未设置 MIHOMO_SHA256；生产环境建议先从官方 Release 核验 SHA-256 并通过 MIHOMO_SHA256 传入。" >&2
    echo "为避免未经校验的安装，已中止。若确认本地测试需要跳过，请显式传入 ALLOW_UNVERIFIED_DOWNLOAD=1。" >&2
    if [[ "${ALLOW_UNVERIFIED_DOWNLOAD:-0}" != "1" ]]; then
      exit 1
    fi
  fi
  gunzip -f "$TMP_DIR/$ARCHIVE"
  RAW="${TMP_DIR}/${ARCHIVE%.gz}"
  chmod 0755 "$RAW"
  "$RAW" -v >/dev/null
  TARGET="$DEST_DIR/mihomo"
  if [[ -f "$TARGET" ]]; then
    cp "$TARGET" "${TARGET}.bak.$(date +%Y%m%d%H%M%S)"
  fi
  STAGED="$(mktemp "$DEST_DIR/.mihomo.XXXXXX")"
  cp "$RAW" "$STAGED"
  chmod 0755 "$STAGED"
  mv -f "$STAGED" "$TARGET"
  echo "安装完成: $TARGET"
  echo "在环境配置中加入:"
  echo "  ROUTER_PROXY_CORE_MODE=local"
  echo "  ROUTER_PROXY_CORE_TYPE=mihomo"
  echo "  ROUTER_PROXY_CORE_BIN=$TARGET"
fi
