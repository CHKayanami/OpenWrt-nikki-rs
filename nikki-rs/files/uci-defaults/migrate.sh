#!/bin/sh

. "$IPKG_INSTROOT/etc/nikki-rs/scripts/include.sh"

# since v1.18.0

mixin_rule=$(uci -q get nikki-rs.mixin.rule); [ -z "$mixin_rule" ] && uci set nikki-rs.mixin.rule=0

mixin_rule_provider=$(uci -q get nikki-rs.mixin.rule_provider); [ -z "$mixin_rule_provider" ] && uci set nikki-rs.mixin.rule_provider=0

# since v1.19.0

uci show nikki-rs | grep -E 'nikki-rs\.@rule\[[[:digit:]]+\].match=' | sed 's/nikki-rs.@rule\[\([[:digit:]]\+\)\].match=.*/rename nikki-rs.@rule[\1].match=matcher/' | uci batch

# since v1.19.1

proxy_fake_ip_ping_hijack=$(uci -q get nikki-rs.proxy.fake_ip_ping_hijack); [ -z "$proxy_fake_ip_ping_hijack" ] && uci set nikki-rs.proxy.fake_ip_ping_hijack=0

# since v1.20.0

mixin_api_port=$(uci -q get nikki-rs.mixin.api_port); [ -n "$mixin_api_port" ] && {
	uci del nikki-rs.mixin.api_port
	uci set nikki-rs.mixin.api_listen="[::]:$mixin_api_port"
}

mixin_dns_port=$(uci -q get nikki-rs.mixin.dns_port); [ -n "$mixin_dns_port" ] && {
	uci del nikki-rs.mixin.dns_port
	uci set nikki-rs.mixin.dns_listen="[::]:$mixin_dns_port"
}

# since v1.22.0

proxy_transparent_proxy=$(uci -q get nikki-rs.proxy.transparent_proxy); [ -n "$proxy_transparent_proxy" ] && {
	uci rename nikki-rs.proxy.transparent_proxy=enabled
	uci rename nikki-rs.proxy.tcp_transparent_proxy_mode=tcp_mode
	uci rename nikki-rs.proxy.udp_transparent_proxy_mode=udp_mode

	uci add nikki-rs router_access_control
	uci set nikki-rs.@router_access_control[-1].enabled=1
	proxy_bypass_user=$(uci -q get nikki-rs.proxy.bypass_user); [ -n "$proxy_bypass_user" ] && {
		for router_access_control_user in $proxy_bypass_user; do
			uci add_list nikki-rs.@router_access_control[-1].user="$router_access_control_user"
		done
	}
	proxy_bypass_group=$(uci -q get nikki-rs.proxy.bypass_group); [ -n "$proxy_bypass_group" ] && {
		for router_access_control_group in $proxy_bypass_group; do
			uci add_list nikki-rs.@router_access_control[-1].group="$router_access_control_group"
		done
	}
	proxy_bypass_cgroup=$(uci -q get nikki-rs.proxy.bypass_cgroup); [ -n "$proxy_bypass_cgroup" ] && {
		for router_access_control_cgroup in $proxy_bypass_cgroup; do
			uci add_list nikki-rs.@router_access_control[-1].cgroup="$router_access_control_cgroup"
		done
	}
	uci set nikki-rs.@router_access_control[-1].proxy=0

	uci add nikki-rs router_access_control
	uci set nikki-rs.@router_access_control[-1].enabled=1
	uci set nikki-rs.@router_access_control[-1].proxy=1

	uci add_list nikki-rs.proxy.lan_inbound_interface=lan

	proxy_access_control_mode=$(uci -q get nikki-rs.proxy.access_control_mode)

	[ "$proxy_access_control_mode" != "all" ] && {
		proxy_acl_ip=$(uci -q get nikki-rs.proxy.acl_ip); [ -n "$proxy_acl_ip" ] && {
			for ip in $proxy_acl_ip; do
				uci add nikki-rs lan_access_control
				uci set nikki-rs.@lan_access_control[-1].enabled=1
				uci add_list nikki-rs.@lan_access_control[-1].ip="$ip"
				[ "$proxy_access_control_mode" = "allow" ] && uci set nikki-rs.@lan_access_control[-1].proxy=1
				[ "$proxy_access_control_mode" = "block" ] && uci set nikki-rs.@lan_access_control[-1].proxy=0
			done
		}
		proxy_acl_ip6=$(uci -q get nikki-rs.proxy.acl_ip6); [ -n "$proxy_acl_ip6" ] && {
			for ip6 in $proxy_acl_ip6; do
				uci add nikki-rs lan_access_control
				uci set nikki-rs.@lan_access_control[-1].enabled=1
				uci add_list nikki-rs.@lan_access_control[-1].ip6="$ip6"
				[ "$proxy_access_control_mode" = "allow" ] && uci set nikki-rs.@lan_access_control[-1].proxy=1
				[ "$proxy_access_control_mode" = "block" ] && uci set nikki-rs.@lan_access_control[-1].proxy=0
			done
		}
		proxy_acl_mac=$(uci -q get nikki-rs.proxy.acl_mac); [ -n "$proxy_acl_mac" ] && {
			for mac in $proxy_acl_mac; do
				uci add nikki-rs lan_access_control
				uci set nikki-rs.@lan_access_control[-1].enabled=1
				uci add_list nikki-rs.@lan_access_control[-1].mac="$mac"
				[ "$proxy_access_control_mode" = "allow" ] && uci set nikki-rs.@lan_access_control[-1].proxy=1
				[ "$proxy_access_control_mode" = "block" ] && uci set nikki-rs.@lan_access_control[-1].proxy=0
			done
		}
	}

	[ "$proxy_access_control_mode" != "allow" ] && {
		uci add nikki-rs lan_access_control
		uci set nikki-rs.@lan_access_control[-1].enabled=1
		uci set nikki-rs.@lan_access_control[-1].proxy=1
	}

	uci del nikki-rs.proxy.access_control_mode
	uci del nikki-rs.proxy.acl_ip
	uci del nikki-rs.proxy.acl_ip6
	uci del nikki-rs.proxy.acl_mac
	uci del nikki-rs.proxy.acl_interface
	uci del nikki-rs.proxy.bypass_user
	uci del nikki-rs.proxy.bypass_group
	uci del nikki-rs.proxy.bypass_cgroup
}

# since v1.23.0

section_routing=$(uci -q get nikki-rs.routing); [ -z "$section_routing" ] && {
	uci set nikki-rs.routing=routing
	uci set nikki-rs.routing.tproxy_fw_mark=0x82
	uci set nikki-rs.routing.tun_fw_mark=0x83
	uci set nikki-rs.routing.tproxy_rule_pref=1026
	uci set nikki-rs.routing.tun_rule_pref=1027
	uci set nikki-rs.routing.tproxy_route_table=82
	uci set nikki-rs.routing.tun_route_table=83
	uci set nikki-rs.routing.cgroup_id=0x12071207
	uci set nikki-rs.routing.cgroup_name=nikki-rs
}

proxy_tun_timeout=$(uci -q get nikki-rs.proxy.tun_timeout); [ -z "$proxy_tun_timeout" ] && uci set nikki-rs.proxy.tun_timeout=30

proxy_tun_interval=$(uci -q get nikki-rs.proxy.tun_interval); [ -z "$proxy_tun_interval" ] && uci set nikki-rs.proxy.tun_interval=1

# since v1.23.1

uci show nikki-rs | grep -o -E 'nikki-rs\.@router_access_control\[[[:digit:]]+\]=router_access_control' | cut -d '=' -f 1 | while read -r router_access_control; do
	for router_access_control_cgroup in $(uci -q get "$router_access_control.cgroup"); do
		[ -d "/sys/fs/cgroup/$router_access_control_cgroup" ] && continue
		[ -d "/sys/fs/cgroup/services/$router_access_control_cgroup" ] && {
			uci del_list "$router_access_control.cgroup=$router_access_control_cgroup"
			uci add_list "$router_access_control.cgroup=services/$router_access_control_cgroup"
		}
	done
done

# since v1.23.3

uci show nikki-rs | grep -o -E 'nikki-rs\.@router_access_control\[[[:digit:]]+\]=router_access_control' | cut -d '=' -f 1 | while read -r router_access_control; do
	router_access_control_proxy=$(uci -q get "$router_access_control.proxy")
	router_access_control_dns=$(uci -q get "$router_access_control.dns")
	[ -z "$router_access_control_dns" ] && uci set "$router_access_control.dns=$router_access_control_proxy"
done

uci show nikki-rs | grep -o -E 'nikki-rs\.@lan_access_control\[[[:digit:]]+\]=lan_access_control' | cut -d '=' -f 1 | while read -r lan_access_control; do
	lan_access_control_proxy=$(uci -q get "$lan_access_control.proxy")
	lan_access_control_dns=$(uci -q get "$lan_access_control.dns")
	[ -z "$lan_access_control_dns" ] && uci set "$lan_access_control.dns=$lan_access_control_proxy"
done

# since v1.24.0

proxy_reserved_ip=$(uci -q get nikki-rs.proxy.reserved_ip); [ -z "$proxy_reserved_ip" ] && {
	uci add_list nikki-rs.proxy.reserved_ip=0.0.0.0/8
	uci add_list nikki-rs.proxy.reserved_ip=10.0.0.0/8
	uci add_list nikki-rs.proxy.reserved_ip=127.0.0.0/8
	uci add_list nikki-rs.proxy.reserved_ip=100.64.0.0/10
	uci add_list nikki-rs.proxy.reserved_ip=169.254.0.0/16
	uci add_list nikki-rs.proxy.reserved_ip=172.16.0.0/12
	uci add_list nikki-rs.proxy.reserved_ip=192.168.0.0/16
	uci add_list nikki-rs.proxy.reserved_ip=224.0.0.0/4
	uci add_list nikki-rs.proxy.reserved_ip=240.0.0.0/4
}

proxy_reserved_ip6=$(uci -q get nikki-rs.proxy.reserved_ip6); [ -z "$proxy_reserved_ip6" ] && {
	uci add_list nikki-rs.proxy.reserved_ip6=::/128
	uci add_list nikki-rs.proxy.reserved_ip6=::1/128
	uci add_list nikki-rs.proxy.reserved_ip6=::ffff:0:0/96
	uci add_list nikki-rs.proxy.reserved_ip6=100::/64
	uci add_list nikki-rs.proxy.reserved_ip6=64:ff9b::/96
	uci add_list nikki-rs.proxy.reserved_ip6=2001::/32
	uci add_list nikki-rs.proxy.reserved_ip6=2001:10::/28
	uci add_list nikki-rs.proxy.reserved_ip6=2001:20::/28
	uci add_list nikki-rs.proxy.reserved_ip6=2001:db8::/32
	uci add_list nikki-rs.proxy.reserved_ip6=2002::/16
	uci add_list nikki-rs.proxy.reserved_ip6=fc00::/7
	uci add_list nikki-rs.proxy.reserved_ip6=fe80::/10
	uci add_list nikki-rs.proxy.reserved_ip6=ff00::/8
}

# since v1.24.3

proxy_bypass_china_mainland_ip=$(uci -q get nikki-rs.proxy.bypass_china_mainland_ip)
proxy_bypass_china_mainland_ip6=$(uci -q get nikki-rs.proxy.bypass_china_mainland_ip6)
[ -n "$proxy_bypass_china_mainland_ip" ] && [ -z "$proxy_bypass_china_mainland_ip6" ] && uci set nikki-rs.proxy.bypass_china_mainland_ip6="$proxy_bypass_china_mainland_ip"

routing_tproxy_fw_mask=$(uci -q get nikki-rs.routing.tproxy_fw_mask); [ -z "$routing_tproxy_fw_mask" ] && uci set nikki-rs.routing.tproxy_fw_mask=0xFF
routing_tun_fw_mask=$(uci -q get nikki-rs.routing.tun_fw_mask); [ -z "$routing_tun_fw_mask" ] && uci set nikki-rs.routing.tun_fw_mask=0xFF

section_procd=$(uci -q get nikki-rs.procd); [ -z "$section_procd" ] && {
	uci set nikki-rs.procd=procd
	fast_reload=$(uci -q get nikki-rs.config.fast_reload)
	[ -n "$fast_reload" ] && uci set nikki-rs.procd.fast_reload="$fast_reload"
	uci del nikki-rs.config.fast_reload
}

# since v1.25.1

routing_dummy_device=$(uci -q get nikki-rs.routing.dummy_device); [ -z "$routing_dummy_device" ] && uci set nikki-rs.routing.dummy_device=nikki-rs-dummy

# since v1.25.2

section_core=$(uci -q get nikki-rs.core); [ -z "$section_core" ] && {
	uci set nikki-rs.core=core
	uci set nikki-rs.core.redirect_listener_name=redir-in
	uci set nikki-rs.core.tproxy_listener_name=tproxy-in
	uci set nikki-rs.core.tun_listener_name=tun-in
}

# since v1.25.3

config_scheduled_restart_cron=$(uci -q get nikki-rs.config.scheduled_restart_cron); [ -z "$config_scheduled_restart_cron" ] && uci rename nikki-rs.config.cron_expression="scheduled_restart_cron"

log_scheduled_clear=$(uci -q get nikki-rs.log.scheduled_clear); [ -z "$log_scheduled_clear" ] && uci set nikki-rs.log.scheduled_clear=1
log_scheduled_clear_cron=$(uci -q get nikki-rs.log.scheduled_clear_cron); [ -z "$log_scheduled_clear_cron" ] && uci set nikki-rs.log.scheduled_clear_cron="*/5 * * * *"
log_scheduled_clear_size_limit=$(uci -q get nikki-rs.log.scheduled_clear_size_limit); [ -z "$log_scheduled_clear_size_limit" ] && uci set nikki-rs.log.scheduled_clear_size_limit=1
log_scheduled_clear_size_limit_unit=$(uci -q get nikki-rs.log.scheduled_clear_size_limit_unit); [ -z "$log_scheduled_clear_size_limit_unit" ] && uci set nikki-rs.log.scheduled_clear_size_limit_unit=MB

# since v1.25.4

config_clear_at_stop=$(uci -q get nikki-rs.log.clear_at_stop); [ -z "$config_clear_at_stop" ] && uci set nikki-rs.log.clear_at_stop=1

rule_provider_scheduled_update=$(uci -q get nikki-rs.mixin.rule_provider_scheduled_update); [ -z "$rule_provider_scheduled_update" ] && uci set nikki-rs.mixin.rule_provider_scheduled_update=0
rule_provider_scheduled_update_cron=$(uci -q get nikki-rs.mixin.rule_provider_scheduled_update_cron); [ -z "$rule_provider_scheduled_update_cron" ] && uci set nikki-rs.mixin.rule_provider_scheduled_update_cron="0 3 * * *"

mixin_ui_internal=$(uci -q get nikki-rs.mixin.ui_internal); [ -z "$mixin_ui_internal" ] && uci set nikki-rs.mixin.ui_internal=0

sniffer_force_domain_name=$(uci -q get nikki-rs.mixin.sniffer_force_domain_name); [ -z "$sniffer_force_domain_name" ] && uci set nikki-rs.mixin.sniffer_force_domain_name=0
sniffer_ignore_domain_name=$(uci -q get nikki-rs.mixin.sniffer_ignore_domain_name); [ -z "$sniffer_ignore_domain_name" ] && uci set nikki-rs.mixin.sniffer_ignore_domain_name=0
sniffer_sniff=$(uci -q get nikki-rs.mixin.sniffer_sniff); [ -z "$sniffer_sniff" ] && uci set nikki-rs.mixin.sniffer_sniff=0

dns_proxy_server_nameserver=$(uci -q get nikki-rs.mixin.dns_proxy_server_nameserver); [ -z "$dns_proxy_server_nameserver" ] && uci set nikki-rs.mixin.dns_proxy_server_nameserver=0

# Older LuCI versions also allowed proxy resolvers in the generic table.
migrate_proxy_nameservers() {
	local i=-1 section legacy="" copied=0 dns_nameserver servers server
	dns_nameserver=$(uci -q get nikki-rs.mixin.dns_nameserver)
	while :; do
		i=$((i + 1))
		section="nikki-rs.@nameserver[$i]"
		uci -q get "$section" >/dev/null || break
		[ "$(uci -q get "$section.type")" = proxy-server-nameserver ] || continue
		legacy="$i $legacy"
		[ "$dns_proxy_server_nameserver" != 1 ] && [ "$dns_nameserver" = 1 ] || continue
		[ "$(uci -q get "$section.enabled")" = 1 ] || continue
		servers=$(uci -q -d '
' get "$section.nameserver") || continue
		while IFS= read -r server; do
			[ -n "$server" ] || continue
			if [ "$copied" = 0 ]; then
				# The disabled dedicated list can contain factory defaults.
				uci -q del nikki-rs.mixin.dns_proxy_server_nameservers
				copied=1
			fi
			uci add_list nikki-rs.mixin.dns_proxy_server_nameservers="$server" || return 1
		done <<EOF
$servers
EOF
	done
	if [ "$copied" = 1 ]; then
		uci set nikki-rs.mixin.dns_proxy_server_nameserver=1 || return 1
	fi
	# Keep old values outside the LuCI table. Change highest indices first.
	for i in $legacy; do
		uci set "nikki-rs.@nameserver[$i]=legacy_nameserver" || return 1
	done
}
migrate_proxy_nameservers || exit 1

# since ebpf support

section_ebpf=$(uci -q get nikki-rs.ebpf); [ -z "$section_ebpf" ] && {
	uci set nikki-rs.ebpf=ebpf
	uci set nikki-rs.ebpf.enabled=0
	uci add_list nikki-rs.ebpf.lan_interface=br-lan
	uci set nikki-rs.ebpf.tproxy_port='12345'
	uci set nikki-rs.ebpf.auto_direct_offload=1
	uci add_list nikki-rs.ebpf.bypass_dscp='4'
	uci add_list nikki-rs.ebpf.bypass_src_ports='22'
	uci add_list nikki-rs.ebpf.bypass_src_ports='67'
	uci add_list nikki-rs.ebpf.bypass_src_ports='68'
	uci add_list nikki-rs.ebpf.bypass_src_ports='5353'
	uci set nikki-rs.ebpf.proxy_local=1
	uci add_list nikki-rs.ebpf.bypass_dst_ips='127.0.0.0/8'
	uci add_list nikki-rs.ebpf.bypass_dst_ips='169.254.0.0/16'
	uci add_list nikki-rs.ebpf.bypass_dst_ips='192.168.0.0/16'
	uci add_list nikki-rs.ebpf.bypass_dst_ips='224.0.0.0/4'
	uci add_list nikki-rs.ebpf.bypass_dst_ips='::1/128'
	uci add_list nikki-rs.ebpf.bypass_dst_ips='fe80::/10'
	uci add_list nikki-rs.ebpf.bypass_dst_ips='ff00::/8'
	uci set nikki-rs.ebpf.proxy_dst_ports='21 22 80 110 143 194 443 465 853 993 995 8080 8443'
}
[ "$(uci -q get nikki-rs.ebpf.wan_interface)" = "auto" ] && uci -q del nikki-rs.ebpf.wan_interface
uci -q del nikki-rs.ebpf.tproxy_udp_port
uci -q del nikki-rs.ebpf.bypass_ports
uci -q del nikki-rs.ebpf.bypass_ips
uci -q del nikki-rs.ebpf.proxy_ports
uci -q del nikki-rs.ebpf.proxy_ips

boot_start=$(uci -q get nikki-rs.config.boot_start); [ -z "$boot_start" ] && uci set nikki-rs.config.boot_start=0

# LAN conntrack classification cache: default on, preserving an explicit opt-out.
proxy_lan_ct_cache=$(uci -q get nikki-rs.proxy.lan_ct_cache); [ -z "$proxy_lan_ct_cache" ] && uci set nikki-rs.proxy.lan_ct_cache=1

# Replace the removed TUN GSO size option with MTU, preserving an explicit MTU.
mixin_tun_mtu=$(uci -q get nikki-rs.mixin.tun_mtu)
mixin_tun_gso_max_size=$(uci -q get nikki-rs.mixin.tun_gso_max_size)
if [ -z "$mixin_tun_mtu" ] && [ -n "$mixin_tun_gso_max_size" ]; then
	uci set nikki-rs.mixin.tun_mtu="$mixin_tun_gso_max_size"
fi
uci -q del nikki-rs.mixin.tun_gso_max_size

# ECMP optimization mixin defaults
mixin_ecmp_global=$(uci -q get nikki-rs.mixin.ecmp_global); [ -z "$mixin_ecmp_global" ] && uci set nikki-rs.mixin.ecmp_global=0
mixin_ecmp_node=$(uci -q get nikki-rs.mixin.ecmp_node); [ -z "$mixin_ecmp_node" ] && uci set nikki-rs.mixin.ecmp_node=0

# commit
uci commit nikki-rs

# exit with 0
exit 0


