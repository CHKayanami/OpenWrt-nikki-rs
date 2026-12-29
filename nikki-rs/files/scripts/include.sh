#!/bin/sh

# paths
HOME_DIR="/etc/nikki-rs"
PROFILES_DIR="$HOME_DIR/profiles"
SUBSCRIPTIONS_DIR="$HOME_DIR/subscriptions"
MIXIN_FILE_PATH="$HOME_DIR/mixin.yaml"
RUN_DIR="$HOME_DIR/run"
RUN_PROFILE_PATH="$RUN_DIR/config.yaml"
PROVIDERS_DIR="$HOME_DIR/providers"
RULE_PROVIDERS_DIR="$PROVIDERS_DIR/rule"
PROXY_PROVIDERS_DIR="$PROVIDERS_DIR/proxy"
DNS_DIR="$HOME_DIR/dns"
BLACK_FILTER_PATH="$DNS_DIR/black_filter"
FAKE_IP_FILTER_PATH="$DNS_DIR/fake_ip_filter"
FALLBACK_FILTER_PATH="$DNS_DIR/fallback_filter"

# log
LOG_DIR="/var/log/nikki-rs"
APP_LOG_PATH="$LOG_DIR/app.log"
CORE_LOG_PATH="$LOG_DIR/core.log"

# temp
TEMP_DIR="/var/run/nikki-rs"
PID_FILE_PATH="$TEMP_DIR/nikki-rs.pid"

STARTED_FLAG_PATH="$TEMP_DIR/started.flag"
BRIDGE_NF_CALL_IPTABLES_FLAG_PATH="$TEMP_DIR/bridge_nf_call_iptables.flag"
BRIDGE_NF_CALL_IP6TABLES_FLAG_PATH="$TEMP_DIR/bridge_nf_call_ip6tables.flag"

# ucode
UCODE_DIR="$HOME_DIR/ucode"
INCLUDE_UC="$UCODE_DIR/include.uc"
MIXIN_UC="$UCODE_DIR/mixin.uc"
ECMP_UC="$UCODE_DIR/ecmp.uc"
HIJACK_UT="$UCODE_DIR/hijack.ut"

# scripts
SH_DIR="$HOME_DIR/scripts"
INCLUDE_SH="$SH_DIR/include.sh"
FIREWALL_INCLUDE_SH="$SH_DIR/firewall_include.sh"

# nftables
NFT_DIR="$HOME_DIR/nftables"
GEOIP_CN_NFT="$NFT_DIR/geoip_cn.nft"
GEOIP6_CN_NFT="$NFT_DIR/geoip6_cn.nft"

# functions
format_filesize() {
	local b; b=1
	local kb; kb=$((b * 1024))
	local mb; mb=$((kb * 1024))
	local gb; gb=$((mb * 1024))
	local tb; tb=$((gb * 1024))
	local pb; pb=$((tb * 1024))
	local size; size="$1"
	if [ -n "$size" ]; then
		if [ "$size" -lt "$kb" ]; then
			echo "$(awk "BEGIN {print $size / $b}") B"
		elif [ "$size" -lt "$mb" ]; then
			echo "$(awk "BEGIN {print $size / $kb}") KB"
		elif [ "$size" -lt "$gb" ]; then
			echo "$(awk "BEGIN {print $size / $mb}") MB"
		elif [ "$size" -lt "$tb" ]; then
			echo "$(awk "BEGIN {print $size / $gb}") GB"
		elif [ "$size" -lt "$pb" ]; then
			echo "$(awk "BEGIN {print $size / $tb}") TB"
		else
			echo "$(awk "BEGIN {print $size / $pb}") PB"
		fi
	fi
}

prepare_files() {
	if [ ! -d "$LOG_DIR" ]; then
		mkdir -p "$LOG_DIR"
	fi
	if [ ! -f "$APP_LOG_PATH" ]; then
		touch "$APP_LOG_PATH"
	fi
	if [ ! -f "$CORE_LOG_PATH" ]; then
		touch "$CORE_LOG_PATH"
	fi
	if [ ! -d "$TEMP_DIR" ]; then
		mkdir -p "$TEMP_DIR"
	fi
	if [ ! -d "$RULE_PROVIDERS_DIR" ]; then
		mkdir -p "$RULE_PROVIDERS_DIR"
	fi
	if [ ! -d "$PROXY_PROVIDERS_DIR" ]; then
		mkdir -p "$PROXY_PROVIDERS_DIR"
	fi
	if [ ! -d "$DNS_DIR" ]; then
		mkdir -p "$DNS_DIR"
	fi
}

log() {
	echo "[$(date "+%Y-%m-%d %H:%M:%S")] [$1] $2" >> "$APP_LOG_PATH"
}

load_hijack_config() {
	local output fields="" arg
	for arg in "$@"; do
		fields="${fields:+$fields }$arg"
	done
	output=$(NIKKI_PROFILE_PATH="$RUN_PROFILE_PATH" NIKKI_NEED_FIELDS="$fields" ucode -S -e '
		import { cursor } from "uci";
		import { resolve_hijack_config, shell_quote } from "/etc/nikki-rs/ucode/include.uc";

		const fields = split(trim(getenv("NIKKI_NEED_FIELDS") ?? ""), " ");
		const opts = { profile_path: getenv("NIKKI_PROFILE_PATH") };
		for (let f in fields) {
			if (f == "all") {
				opts.need_redir = true;
				opts.need_tproxy = true;
				opts.need_tun = true;
				opts.need_dns_port = true;
				opts.need_fake_ip = true;
			} else if (f == "redir") {
				opts.need_redir = true;
			} else if (f == "tproxy") {
				opts.need_tproxy = true;
			} else if (f == "tun") {
				opts.need_tun = true;
			} else if (f == "dns_port") {
				opts.need_dns_port = true;
			} else if (f == "fake_ip") {
				opts.need_fake_ip = true;
			}
		}

		const cfg = resolve_hijack_config(cursor(), opts);
		printf("hijack_redir_port=%s\n", shell_quote(cfg.redir_port ?? ""));
		printf("hijack_tproxy_port=%s\n", shell_quote(cfg.tproxy_port ?? ""));
		printf("hijack_tun_device=%s\n", shell_quote(cfg.tun_device ?? ""));
		printf("hijack_dns_enabled=%s\n", shell_quote(cfg.dns_enabled ? "1" : "0"));
		printf("hijack_dns_tcp_port=%s\n", shell_quote(cfg.dns_tcp_port ?? ""));
		printf("hijack_dns_udp_port=%s\n", shell_quote(cfg.dns_udp_port ?? ""));
		printf("hijack_dns_mode=%s\n", shell_quote(cfg.dns_mode ?? ""));
		printf("hijack_fake_ip_range=%s\n", shell_quote(cfg.fake_ip_range ?? ""));
		printf("hijack_fake_ip6_range=%s\n", shell_quote(cfg.fake_ip6_range ?? ""));
	') || return 1
	eval "$output"
}
