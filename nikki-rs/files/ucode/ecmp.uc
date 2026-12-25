#!/usr/bin/ucode

'use strict';

import { access, mkdir, open, readfile, unlink, writefile } from 'fs';
import { cursor } from 'uci';
import {
	uci_bool,
	uci_int,
	uci_array,
	shell_quote,
	is_ecmp_supported_proxy,
	load_yaml_file,
	normalize_ecmp_option,
	resolve_writable_provider_path
} from '/etc/nikki-rs/ucode/include.uc';

function write_preserve_attrs(target_path, content) {
	const fp = open(target_path, 'w');
	if (!fp) {
		die(`Failed to open for writing: ${target_path}`);
	}
	const written = fp.write(content);
	fp.close();
	if (written == null) {
		die(`Failed to write content to: ${target_path}`);
	}
}

function rollback_backups(backup_dir) {
	if (!backup_dir || length(backup_dir) == 0) {
		return;
	}
	const meta_path = `${backup_dir}/rollback.json`;
	if (!access(meta_path, 'r')) {
		return;
	}
	const raw = readfile(meta_path);
	if (raw == null || length(trim(raw)) == 0) {
		return;
	}
	let records = null;
	try {
		records = json(raw);
	} catch (e) {
		return;
	}
	if (type(records) != 'array') {
		return;
	}
	for (let i = length(records) - 1; i >= 0; i--) {
		const rec = records[i];
		if (type(rec) != 'object' || !rec.path || !rec.backup) {
			continue;
		}
		const content = readfile(rec.backup);
		if (content == null) {
			continue;
		}
		const fp = open(rec.path, 'w');
		if (fp) {
			fp.write(content);
			fp.close();
		}
	}
}

function arrays_equal(a, b) {
	const arr_a = type(a) == 'array' ? a : [];
	const arr_b = type(b) == 'array' ? b : [];
	if (length(arr_a) != length(arr_b)) {
		return false;
	}
	for (let i = 0; i < length(arr_a); i++) {
		if (arr_a[i] !== arr_b[i]) {
			return false;
		}
	}
	return true;
}

function ecmp_value_equal(current_raw, target_val) {
	if (target_val === false) {
		if (current_raw == null || current_raw === false) {
			return true;
		}
		const cur_norm = normalize_ecmp_option(current_raw);
		return cur_norm != null && cur_norm.enabled === false;
	}
	if (current_raw == null) {
		return false;
	}
	const cur = normalize_ecmp_option(current_raw);
	const tgt = normalize_ecmp_option(target_val);
	if (cur == null || tgt == null) {
		return false;
	}
	return (
		cur.enabled === tgt.enabled &&
		cur.mode === tgt.mode &&
		cur.strategy === tgt.strategy &&
		cur.stock === tgt.stock &&
		cur.port_range === tgt.port_range &&
		cur.ip_version === tgt.ip_version &&
		cur.disable_ipv6_autoflowlabel === tgt.disable_ipv6_autoflowlabel &&
		arrays_equal(cur.exclude_ports, tgt.exclude_ports)
	);
}

function collect_patches(proxies, node_map) {
	const patches = [];
	if (type(proxies) != 'array') {
		return patches;
	}
	for (let i = 0; i < length(proxies); i++) {
		const p = proxies[i];
		if (!is_ecmp_supported_proxy(p)) {
			continue;
		}
		if (!exists(node_map, p.name)) {
			continue;
		}
		const target_val = node_map[p.name];
		if (ecmp_value_equal(p.ecmp, target_val)) {
			continue;
		}
		push(patches, { idx: i, ecmp: target_val });
	}
	return patches;
}

function patch_yaml_targeted(target_path, patches, backup_dir, backup_records) {
	if (length(patches) == 0) {
		return false;
	}
	mkdir('/var/run/nikki-rs');
	const tmp_base = `/var/run/nikki-rs/ecmp_patch_${time()}_${length(backup_records)}`;
	const json_tmp = `${tmp_base}.json`;
	const yaml_patch_tmp = `${tmp_base}.patch.yaml`;
	const out_tmp = `${tmp_base}.out.yaml`;

	const patch_values = map(patches, (item) => item.ecmp);
	if (writefile(json_tmp, sprintf('%J', patch_values)) == null) {
		die(`Failed to write temporary patch JSON: ${json_tmp}`);
	}
	const rc_patch = system(`yq -M -p json -o yaml ${shell_quote(json_tmp)} > ${shell_quote(yaml_patch_tmp)}`);
	unlink(json_tmp);
	if (rc_patch != 0) {
		unlink(yaml_patch_tmp);
		die(`Failed to render ECMP patch YAML for ${target_path}`);
	}

	let expr = 'select(fi == 0) as $doc | select(fi == 1) as $p | $doc';
	for (let i = 0; i < length(patches); i++) {
		expr += ` | .proxies[${patches[i].idx}].ecmp = $p[${i}]`;
	}

	const rc_apply = system(
		`yq -M eval-all ${shell_quote(expr)} ${shell_quote(target_path)} ${shell_quote(yaml_patch_tmp)} > ${shell_quote(out_tmp)} 2>/dev/null`
	);
	unlink(yaml_patch_tmp);
	if (rc_apply != 0) {
		unlink(out_tmp);
		die(`Failed to patch YAML file: ${target_path}`);
	}

	const new_content = readfile(out_tmp);
	unlink(out_tmp);
	if (new_content == null || length(trim(new_content)) == 0) {
		die(`Empty YAML output after patching: ${target_path}`);
	}

	if (backup_dir && length(backup_dir) > 0) {
		const orig_content = readfile(target_path);
		if (orig_content == null) {
			die(`Failed to read original file for backup: ${target_path}`);
		}
		mkdir(backup_dir);
		const backup_path = `${backup_dir}/file_${length(backup_records) + 1}.bak`;
		if (writefile(backup_path, orig_content) == null) {
			die(`Failed to write backup file: ${backup_path}`);
		}
		push(backup_records, { path: target_path, backup: backup_path });
		if (writefile(`${backup_dir}/rollback.json`, sprintf('%J', backup_records)) == null) {
			die(`Failed to write rollback metadata in ${backup_dir}`);
		}
	}

	write_preserve_attrs(target_path, new_content);
	return true;
}

if (ARGV[0] == '--rollback') {
	rollback_backups(ARGV[1] || '');
	exit(0);
}

const config_path = ARGV[0];
const run_dir = ARGV[1] || '/etc/nikki-rs/run';
const backup_dir = ARGV[2] || '';

if (!config_path || length(config_path) == 0) {
	die('Missing config path argument');
}

const uci = cursor();

if (!uci_bool(uci.get('nikki-rs', 'mixin', 'ecmp_node'))) {
	exit(0);
}

const node_map = {};
uci.foreach('nikki-rs', 'ecmp_node', (section) => {
	if (type(section.tag) != 'string' || length(trim(section.tag)) == 0) {
		return;
	}
	const tag = section.tag;
	if (!uci_bool(section.enabled)) {
		node_map[tag] = false;
		return;
	}
	const opt = {
		enabled: true,
		mode: section.mode == 'observe' ? 'observe' : 'live',
		strategy: section.strategy == 'percentile' ? 'percentile' : 'auto',
		'ip-version': index(['auto', 'ipv4', 'ipv6'], section.ip_version) >= 0 ? section.ip_version : 'auto',
		'disable-ipv6-autoflowlabel': section.disable_ipv6_autoflowlabel == null ? true : uci_bool(section.disable_ipv6_autoflowlabel)
	};
	const stock_str = trim(sprintf('%s', section.stock ?? ''));
	if (length(stock_str) > 0) {
		const stock = uci_int(stock_str);
		if (stock != null && stock >= 4 && stock <= 128) {
			opt.stock = stock;
		}
	}
	const port_range = trim(sprintf('%s', section.port_range ?? ''));
	if (length(port_range) > 0) {
		opt['port-range'] = port_range;
	}
	const exclude_ports = filter(
		map(uci_array(section.exclude_ports), (v) => trim(sprintf('%s', v ?? ''))),
		(v) => length(v) > 0
	);
	if (length(exclude_ports) > 0) {
		opt['exclude-ports'] = exclude_ports;
	}
	node_map[tag] = opt;
});

if (length(keys(node_map)) == 0) {
	exit(0);
}

const cfg = load_yaml_file(config_path);
if (type(cfg) != 'object') {
	die(`Failed to parse YAML config: ${config_path}`);
}

const backup_records = [];
const cfg_patches = collect_patches(cfg.proxies, node_map);
if (length(cfg_patches) > 0) {
	patch_yaml_targeted(config_path, cfg_patches, '', backup_records);
}

if (type(cfg['proxy-providers']) == 'object') {
	const patched_files = {};
	for (let pname in keys(cfg['proxy-providers'])) {
		const pdef = cfg['proxy-providers'][pname];
		if (type(pdef) != 'object') {
			continue;
		}
		const ptype = type(pdef.type) == 'string' ? lc(trim(pdef.type)) : '';
		// Only patch local file providers in place; ignore remote providers requiring download.
		if (ptype != 'file') {
			continue;
		}
		const real_path = resolve_writable_provider_path(pdef.path, run_dir, config_path);
		if (real_path == null || exists(patched_files, real_path)) {
			continue;
		}
		const pdoc = load_yaml_file(real_path);
		if (type(pdoc) != 'object') {
			continue;
		}
		const provider_patches = collect_patches(pdoc.proxies, node_map);
		if (length(provider_patches) > 0) {
			patch_yaml_targeted(real_path, provider_patches, backup_dir, backup_records);
		}
		patched_files[real_path] = true;
	}
}
