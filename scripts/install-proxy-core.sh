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
  # 默认使用已验收的官方 Release SHA-256；可通过 SING_BOX_SHA256 覆盖。
  if [[ -n "${SING_BOX_SHA256:-}" ]]; then
    EXPECTED="$SING_BOX_SHA256"
  elif [[ "$ARCH" == "amd64" ]]; then
    EXPECTED="4ee312005becc6cdb9315508f42238d2908eac62cde895d2000aa278ec7feeec"
  elif [[ "$ARCH" == "arm64" ]]; then
    EXPECTED="ec4d676f4f92b6f75065eb9b8e5ea9a3f4181d0624ba1517b5bebd4409bf4182"
  else
    echo "缺少 ${ARCHIVE} 的内置校验和，请设置 SING_BOX_SHA256 后重试" >&2
    exit 1
  fi
  echo "${EXPECTED}  $TMP_DIR/$ARCHIVE" | sha256sum -c -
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
  # 默认使用已验收的官方 Release SHA-256；可通过 MIHOMO_SHA256 覆盖。
  if [[ -n "${MIHOMO_SHA256:-}" ]]; then
    EXPECTED="$MIHOMO_SHA256"
  elif [[ "$ARCH" == "amd64" ]]; then
    EXPECTED="fd5dffb1d8b3a9428fc63b42dc31c7620165cb46a76e0fe313eb1d41ef4d0f69"
  elif [[ "$ARCH" == "arm64" ]]; then
    EXPECTED="8ded8c0519e8c10cecdc0e41f1317e798c47947f7337c91a562600ab3ce60925"
  else
    echo "缺少 ${ARCHIVE} 的内置校验和，请设置 MIHOMO_SHA256 后重试" >&2
    exit 1
  fi
  echo "${EXPECTED}  $TMP_DIR/$ARCHIVE" | sha256sum -c -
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
