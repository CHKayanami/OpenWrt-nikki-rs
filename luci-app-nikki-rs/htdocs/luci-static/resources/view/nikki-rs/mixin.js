'use strict';
'require form';
'require view';
'require uci';
'require ui';
'require fs';
'require network';
'require poll';
'require tools.widgets as widgets';
'require tools.nikki-rs as nikki';

const ECMP_DOC_URL = 'https://chkayanami.github.io/clash-rs-alpha-docs/configuration/ecmp';
const ECMP_MIN_PORT = 1024;
const ECMP_MIN_USABLE_PORTS = 64;

function parseEcmpPortRange(raw) {
    if (raw == null) return null;
    const match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(String(raw));
    if (!match) return null;
    const start = parseInt(match[1], 10);
    const end = parseInt(match[2], 10);
    if (start < ECMP_MIN_PORT || end > 65535 || end < start) return null;
    return { start: start, end: end };
}

function parseEcmpExcludePorts(entries) {
    const raw = [];
    const list = Array.isArray(entries) ? entries : (entries != null ? [entries] : []);
    for (const entry of list) {
        if (entry == null) continue;
        for (const piece of String(entry).split(',')) {
            const part = piece.trim();
            if (!part) continue;
            const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
            if (rangeMatch) {
                const start = parseInt(rangeMatch[1], 10);
                const end = parseInt(rangeMatch[2], 10);
                if (start < 1 || end > 65535 || end < start) return null;
                raw.push([start, end]);
            } else if (/^\d+$/.test(part)) {
                const port = parseInt(part, 10);
                if (port < 1 || port > 65535) return null;
                raw.push([port, port]);
            } else {
                return null;
            }
        }
    }
    raw.sort(function (a, b) {
        return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1];
    });
    const merged = [];
    for (const item of raw) {
        const last = merged[merged.length - 1];
        if (last && item[0] <= last[1] + 1) {
            if (item[1] > last[1]) last[1] = item[1];
        } else {
            merged.push([item[0], item[1]]);
        }
    }
    return merged;
}

function countUsableEcmpPorts(range, exclusions) {
    const total = range.end - range.start + 1;
    let excluded = 0;
    for (const pair of exclusions) {
        const lo = pair[0];
        const hi = pair[1];
        if (hi < range.start) continue;
        if (lo > range.end) break;
        const overlapLo = Math.max(lo, range.start);
        const overlapHi = Math.min(hi, range.end);
        if (overlapLo <= overlapHi) {
            excluded += overlapHi - overlapLo + 1;
        }
    }
    return Math.max(0, total - excluded);
}

function isIP(host) {
    if (!host) return false;
    host = host.replace(/[\[\]"]/g, '').trim();
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
    if (host.includes(':')) return true;
    return false;
}

function parseQuery(queryString) {
    const params = {};
    if (!queryString) return params;
    const pairs = queryString.split('&');
    for (const pair of pairs) {
        if (!pair) continue;
        const eq = pair.indexOf('=');
        if (eq > 0) {
            const k = decodeURIComponent(pair.substring(0, eq));
            const v = decodeURIComponent(pair.substring(eq + 1));
            params[k] = v;
        } else {
            params[decodeURIComponent(pair)] = '';
        }
    }
    return params;
}

function parseHostPort(hostPort, defaultPort = 443) {
    if (!hostPort) return { server: '', port: defaultPort };
    let hp = hostPort.trim();
    let server = hp;
    let port = defaultPort;

    const bracketClose = hp.lastIndexOf(']');
    if (bracketClose >= 0) {
        server = hp.substring(0, bracketClose + 1);
        const remainder = hp.substring(bracketClose + 1);
        const colonIdx = remainder.indexOf(':');
        if (colonIdx >= 0) {
            const p = parseInt(remainder.substring(colonIdx + 1), 10);
            if (!isNaN(p)) port = p;
        }
    } else {
        const colons = hp.split(':');
        if (colons.length === 2) {
            server = colons[0];
            const p = parseInt(colons[1], 10);
            if (!isNaN(p)) port = p;
        } else if (colons.length > 2) {
            server = hp;
        }
    }

    server = server.replace(/[\[\]"]/g, '').trim();
    return { server, port };
}

function parseLinkToObject(link) {
    if (!link) return null;
    link = link.trim();
    if (!link) return null;

    if (link.startsWith('anytls://')) {
        let rest = link.substring(9);
        let name = '';
        const hashIdx = rest.indexOf('#');
        if (hashIdx >= 0) {
            name = decodeURIComponent(rest.substring(hashIdx + 1));
            rest = rest.substring(0, hashIdx);
        }
        let queryStr = '';
        const queryIdx = rest.indexOf('?');
        if (queryIdx >= 0) {
            queryStr = rest.substring(queryIdx + 1);
            rest = rest.substring(0, queryIdx);
        }
        const atIdx = rest.indexOf('@');
        if (atIdx < 0) return null;
        const password = decodeURIComponent(rest.substring(0, atIdx));
        const hostPort = rest.substring(atIdx + 1);
        const { server, port } = parseHostPort(hostPort, 443);
        const params = parseQuery(queryStr);
        const obj = {
            name: name || `${server}:${port}`,
            type: 'anytls',
            server: server,
            port: port,
            password: password,
            udp: true
        };
        const sni = params.sni || params.peer || params.servername;
        if (sni) {
            obj.sni = sni;
        } else if (isIP(server)) {
            obj.sni = 'itunes.apple.com';
        } else {
            obj.sni = server;
        }
        const insecure = params.insecure || params['skip-cert-verify'] || params.allowInsecure;
        if (insecure === '1' || insecure === 'true') {
            obj['skip-cert-verify'] = true;
        }
        const fp = params.fp || params['client-fingerprint'] || params.fingerprint;
        if (fp) {
            obj['client-fingerprint'] = fp;
        }
        if (params.alpn) {
            obj.alpn = params.alpn.split(',');
        }
        const idleCheck = params['idle-session-check-interval'] || params.idle_session_check_interval;
        if (idleCheck) {
            obj['idle-session-check-interval'] = parseInt(idleCheck, 10);
        }
        const idleTimeout = params['idle-session-timeout'] || params.idle_session_timeout;
        if (idleTimeout) {
            obj['idle-session-timeout'] = parseInt(idleTimeout, 10);
        }
        const minIdle = params['min-idle-session'] || params.min_idle_session;
        if (minIdle) {
            obj['min-idle-session'] = parseInt(minIdle, 10);
        }
        return obj;
    }

    if (link.startsWith('vless://')) {
        let rest = link.substring(8);
        let name = '';
        const hashIdx = rest.indexOf('#');
        if (hashIdx >= 0) {
            name = decodeURIComponent(rest.substring(hashIdx + 1));
            rest = rest.substring(0, hashIdx);
        }
        let queryStr = '';
        const queryIdx = rest.indexOf('?');
        if (queryIdx >= 0) {
            queryStr = rest.substring(queryIdx + 1);
            rest = rest.substring(0, queryIdx);
        }
        const atIdx = rest.indexOf('@');
        if (atIdx < 0) return null;
        const uuid = decodeURIComponent(rest.substring(0, atIdx));
        const hostPort = rest.substring(atIdx + 1);
        const { server, port } = parseHostPort(hostPort, 443);
        const params = parseQuery(queryStr);
        const obj = {
            name: name || `${server}:${port}`,
            type: 'vless',
            server: server,
            port: port,
            uuid: uuid,
            udp: true
        };
        if (params.flow) obj.flow = params.flow;
        const netType = params.type || params.net;
        if (netType) obj.network = netType;
        const sec = params.security;
        if (sec === 'tls') {
            obj.tls = true;
        } else if (sec === 'reality') {
            obj.tls = true;
            const realityOpts = {};
            if (params.pbk) realityOpts['public-key'] = params.pbk;
            if (params.sid) realityOpts['short-id'] = params.sid;
            if (params.spx) realityOpts['spider-x'] = params.spx;
            obj['reality-opts'] = realityOpts;
        }
        const sni = params.sni || params.servername;
        if (sni) {
            obj.servername = sni;
        } else if (obj.tls) {
            obj.servername = isIP(server) ? 'itunes.apple.com' : server;
        }
        if (params.fp) obj['client-fingerprint'] = params.fp;
        if (params.alpn) obj.alpn = params.alpn.split(',');
        if (obj.network === 'ws') {
            const wsOpts = {};
            if (params.path) wsOpts.path = params.path;
            if (params.host) wsOpts.headers = { Host: params.host };
            obj['ws-opts'] = wsOpts;
        } else if (obj.network === 'grpc') {
            if (params.serviceName) {
                obj['grpc-opts'] = { 'grpc-service-name': params.serviceName };
            }
        }
        return obj;
    }

    if (link.startsWith('vmess://')) {
        let b64 = link.substring(8);
        let nameOverride = '';
        const hashIdx = b64.indexOf('#');
        if (hashIdx >= 0) {
            nameOverride = decodeURIComponent(b64.substring(hashIdx + 1));
            b64 = b64.substring(0, hashIdx);
        }
        try {
            const jsonStr = window.atob(b64);
            const vobj = JSON.parse(jsonStr);
            const server = (vobj.add || '').replace(/[\[\]"]/g, '').trim();
            const obj = {
                name: nameOverride || vobj.ps || 'vmess',
                type: 'vmess',
                server: server,
                port: parseInt(vobj.port, 10),
                uuid: vobj.id,
                alterId: parseInt(vobj.aid || 0, 10),
                cipher: vobj.scy || 'auto',
                udp: true
            };
            if (vobj.tls === 'tls') {
                obj.tls = true;
                const sni = vobj.sni || vobj.host;
                if (sni) {
                    obj.servername = sni;
                } else {
                    obj.servername = isIP(server) ? 'itunes.apple.com' : server;
                }
            }
            if (vobj.net) obj.network = vobj.net;
            if (vobj.net === 'ws') {
                const wsOpts = {};
                if (vobj.path) wsOpts.path = vobj.path;
                if (vobj.host) wsOpts.headers = { Host: vobj.host };
                obj['ws-opts'] = wsOpts;
            }
            if (vobj.fp) obj['client-fingerprint'] = vobj.fp;
            return obj;
        } catch (e) {
            return null;
        }
    }

    if (link.startsWith('ss://')) {
        let rest = link.substring(5);
        let name = '';
        const hashIdx = rest.indexOf('#');
        if (hashIdx >= 0) {
            name = decodeURIComponent(rest.substring(hashIdx + 1));
            rest = rest.substring(0, hashIdx);
        }
        let cipher = '', password = '', hostPort = '';
        const atIdx = rest.indexOf('@');
        if (atIdx >= 0) {
            let userinfo = rest.substring(0, atIdx);
            hostPort = rest.substring(atIdx + 1);
            if (!userinfo.includes(':')) {
                try { userinfo = window.atob(userinfo); } catch (e) { }
            }
            const colonUser = userinfo.indexOf(':');
            if (colonUser >= 0) {
                cipher = decodeURIComponent(userinfo.substring(0, colonUser));
                password = decodeURIComponent(userinfo.substring(colonUser + 1));
            }
        } else {
            try {
                const decoded = window.atob(rest);
                const at = decoded.indexOf('@');
                if (at >= 0) {
                    let userinfo = decoded.substring(0, at);
                    hostPort = decoded.substring(at + 1);
                    const colonU = userinfo.indexOf(':');
                    if (colonU >= 0) {
                        cipher = decodeURIComponent(userinfo.substring(0, colonU));
                        password = decodeURIComponent(userinfo.substring(colonU + 1));
                    }
                }
            } catch (e) { }
        }
        const { server, port } = parseHostPort(hostPort, 8388);
        if (!server) return null;
        return {
            name: name || `${server}:${port}`,
            type: 'ss',
            server: server,
            port: port,
            cipher: cipher,
            password: password,
            udp: true
        };
    }

    if (link.startsWith('trojan://')) {
        let rest = link.substring(9);
        let name = '';
        const hashIdx = rest.indexOf('#');
        if (hashIdx >= 0) {
            name = decodeURIComponent(rest.substring(hashIdx + 1));
            rest = rest.substring(0, hashIdx);
        }
        let queryStr = '';
        const queryIdx = rest.indexOf('?');
        if (queryIdx >= 0) {
            queryStr = rest.substring(queryIdx + 1);
            rest = rest.substring(0, queryIdx);
        }
        const atIdx = rest.indexOf('@');
        if (atIdx < 0) return null;
        const password = decodeURIComponent(rest.substring(0, atIdx));
        const hostPort = rest.substring(atIdx + 1);
        const { server, port } = parseHostPort(hostPort, 443);
        const params = parseQuery(queryStr);
        const obj = {
            name: name || `${server}:${port}`,
            type: 'trojan',
            server: server,
            port: port,
            password: password,
            udp: true
        };
        const sni = params.sni || params.peer;
        if (sni) {
            obj.sni = sni;
        } else {
            obj.sni = isIP(server) ? 'itunes.apple.com' : server;
        }
        if (params.type) obj.network = params.type;
        if (obj.network === 'ws') {
            const wsOpts = {};
            if (params.path) wsOpts.path = params.path;
            if (params.host) wsOpts.headers = { Host: params.host };
            obj['ws-opts'] = wsOpts;
        }
        return obj;
    }

    if (link.startsWith('hysteria2://') || link.startsWith('hy2://')) {
        let schemeLen = link.startsWith('hy2://') ? 6 : 12;
        let rest = link.substring(schemeLen);
        let name = '';
        const hashIdx = rest.indexOf('#');
        if (hashIdx >= 0) {
            name = decodeURIComponent(rest.substring(hashIdx + 1));
            rest = rest.substring(0, hashIdx);
        }
        let queryStr = '';
        const queryIdx = rest.indexOf('?');
        if (queryIdx >= 0) {
            queryStr = rest.substring(queryIdx + 1);
            rest = rest.substring(0, queryIdx);
        }
        const atIdx = rest.indexOf('@');
        let password = '';
        let hostPort = rest;
        if (atIdx >= 0) {
            password = decodeURIComponent(rest.substring(0, atIdx));
            hostPort = rest.substring(atIdx + 1);
        }
        const { server, port } = parseHostPort(hostPort, 443);
        const params = parseQuery(queryStr);
        const obj = {
            name: name || `${server}:${port}`,
            type: 'hysteria2',
            server: server,
            port: port,
            password: password
        };
        const sni = params.sni || params.peer;
        if (sni) {
            obj.sni = sni;
        } else if (isIP(server)) {
            obj.sni = 'itunes.apple.com';
        } else {
            obj.sni = server;
        }
        const insecure = params.insecure || params['skip-cert-verify'] || params.allowInsecure;
        if (insecure === '1' || insecure === 'true') {
            obj['skip-cert-verify'] = true;
        }
        if (params.alpn) {
            obj.alpn = params.alpn.split(',');
        }
        if (params.obfs) {
            obj.obfs = params.obfs;
            const obfsPass = params['obfs-password'] || params['obfs_password'] || params['obfs-pass'] || params['obfs_pass'];
            if (obfsPass) obj['obfs-password'] = obfsPass;
        }
        const ports = params.ports || params.mport;
        if (ports) obj.ports = ports;
        return obj;
    }

    if (link.startsWith('tuic://')) {
        let rest = link.substring(7);
        let name = '';
        const hashIdx = rest.indexOf('#');
        if (hashIdx >= 0) {
            name = decodeURIComponent(rest.substring(hashIdx + 1));
            rest = rest.substring(0, hashIdx);
        }
        let queryStr = '';
        const queryIdx = rest.indexOf('?');
        if (queryIdx >= 0) {
            queryStr = rest.substring(queryIdx + 1);
            rest = rest.substring(0, queryIdx);
        }
        const atIdx = rest.indexOf('@');
        if (atIdx < 0) return null;
        const userPass = rest.substring(0, atIdx);
        const hostPort = rest.substring(atIdx + 1);
        let uuid = '', password = '';
        const colonUp = userPass.indexOf(':');
        if (colonUp >= 0) {
            uuid = decodeURIComponent(userPass.substring(0, colonUp));
            password = decodeURIComponent(userPass.substring(colonUp + 1));
        } else {
            uuid = decodeURIComponent(userPass);
        }
        const { server, port } = parseHostPort(hostPort, 8443);
        const params = parseQuery(queryStr);
        const obj = {
            name: name || `${server}:${port}`,
            type: 'tuic',
            server: server,
            port: port,
            uuid: uuid,
            password: password
        };
        const sni = params.sni || params.peer;
        if (sni) {
            obj.sni = sni;
        } else if (isIP(server)) {
            obj.sni = 'itunes.apple.com';
        } else {
            obj.sni = server;
        }
        if (params.congestion_control) obj['congestion-controller'] = params.congestion_control;
        return obj;
    }

    return null;
}

function objectToYaml(obj, indent = 0) {
    if (obj === null || obj === undefined) return '';
    const spaces = ' '.repeat(indent);
    let result = '';

    if (Array.isArray(obj)) {
        for (const item of obj) {
            if (typeof item === 'object' && item !== null) {
                const keys = Object.keys(item);
                if (keys.length > 0) {
                    result += `${spaces}- ${keys[0]}: ${formatYamlValue(item[keys[0]])}\n`;
                    for (let i = 1; i < keys.length; i++) {
                        const key = keys[i];
                        const val = item[key];
                        if (typeof val === 'object' && val !== null) {
                            result += `${spaces}  ${key}:\n${objectToYaml(val, indent + 4)}`;
                        } else {
                            result += `${spaces}  ${key}: ${formatYamlValue(val)}\n`;
                        }
                    }
                }
            } else {
                result += `${spaces}- ${formatYamlValue(item)}\n`;
            }
        }
        return result;
    }

    for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (val === undefined || val === null) continue;
        if (typeof val === 'object' && !Array.isArray(val)) {
            result += `${spaces}${key}:\n${objectToYaml(val, indent + 2)}`;
        } else if (Array.isArray(val)) {
            result += `${spaces}${key}:\n`;
            for (const sub of val) {
                result += `${spaces}  - ${formatYamlValue(sub)}\n`;
            }
        } else {
            result += `${spaces}${key}: ${formatYamlValue(val)}\n`;
        }
    }
    return result;
}

function formatYamlValue(val) {
    if (typeof val === 'boolean') return val ? 'true' : 'false';
    if (typeof val === 'number') return String(val);
    if (typeof val === 'string') {
        if (/^[a-zA-Z0-9_\-\.\:\/]+$/.test(val) && val !== 'true' && val !== 'false') {
            return val;
        }
        return JSON.stringify(val);
    }
    return String(val);
}

return view.extend({
    load: function () {
        return Promise.all([
            uci.load('nikki-rs'),
            network.getNetworks(),
        ]);
    },
    render: function (data) {
        const networks = data[1];

        let m, s, o, so;

        m = new form.Map('nikki-rs');

        s = m.section(form.NamedSection, 'mixin', 'mixin', _('Mixin Option'));

        s.tab('proxy_node', _('Proxy Node Config'));

        o = s.taboption('proxy_node', form.Flag, 'proxy_node', _('Append Proxy Node'));
        o.rmempty = false;

        o = s.taboption('proxy_node', form.SectionValue, '_proxy_nodes', form.GridSection, 'proxy_node', _('Edit Proxy Nodes'), _('Supported protocols: %s').format('anytls, vless, vmess, ss, trojan, hysteria2 (hy2), tuic'));
        o.retain = true;
        o.depends('proxy_node', '1');

        o.subsection.anonymous = true;
        o.subsection.addremove = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.default = 1;
        so.editable = true;
        so.modalonly = false;
        so.rmempty = false;

        var nameOption = o.subsection.option(form.Value, 'name', _('Name'));
        nameOption.placeholder = _('Extracted from link if empty');

        var linkOption = o.subsection.option(form.TextValue, 'link', _('Node Link'), _('Supported protocols: %s').format('anytls, vless, vmess, ss, trojan, hysteria2 (hy2), tuic'));
        linkOption.rmempty = false;
        linkOption.rows = 3;
        linkOption.placeholder = 'anytls://... or vless://...';
        linkOption.width = '20%';
        linkOption.textvalue = function (section_id) {
            var cval = this.cfgvalue(section_id);
            if (cval == null)
                cval = this.default;
            if (cval != null && cval.length > 40)
                return cval.substring(0, 40) + '…';
            return cval || '';
        };

        var yamlOption = o.subsection.option(form.TextValue, 'yaml', _('YAML Configuration'));
        yamlOption.rows = 8;
        yamlOption.placeholder = _('Automatically generated from link or edit manually');
        yamlOption.modalonly = true;

        so = o.subsection.option(form.Button, 'regenerate');
        so.editable = true;
        so.inputstyle = 'action';
        so.inputtitle = _('Regenerate');
        so.modalonly = false;
        so.onclick = function (ev, section_id) {
            var linkVal = uci.get('nikki-rs', section_id, 'link');

            if (!linkVal) {
                alert(_('Please save the node link first, then click Regenerate.'));
                return Promise.resolve();
            }

            var parsedObj = parseLinkToObject(linkVal);
            if (!parsedObj) {
                alert(_('Failed to parse node link.'));
                return Promise.resolve();
            }

            var nameVal = uci.get('nikki-rs', section_id, 'name');
            if (nameVal && nameVal.trim() !== '') {
                parsedObj.name = nameVal.trim();
            } else if (parsedObj.name) {
                uci.set('nikki-rs', section_id, 'name', parsedObj.name);
            }

            var yamlStr = objectToYaml(parsedObj);
            uci.set('nikki-rs', section_id, 'yaml', yamlStr);

            return uci.save().then(function () {
                window.location.reload();
            });
        };

        var origHandleModalSave = o.subsection.handleModalSave;
        o.subsection.handleModalSave = function (modalMap, ev) {
            var section_id = modalMap.section;
            var linkFormVal = modalMap.lookupOption('link', section_id)[0].getUIElement(section_id).getValue();
            var yamlEl = modalMap.lookupOption('yaml', section_id)[0].getUIElement(section_id);
            var yamlFormVal = yamlEl.getValue(section_id);
            var nameEl = modalMap.lookupOption('name', section_id)[0].getUIElement(section_id);
            var nameFormVal = nameEl.getValue(section_id);

            if (linkFormVal && (!yamlFormVal || !yamlFormVal.trim())) {
                var parsedObj = parseLinkToObject(linkFormVal);
                if (parsedObj) {
                    if (nameFormVal && nameFormVal.trim() !== '') {
                        parsedObj.name = nameFormVal.trim();
                    } else if (parsedObj.name) {
                        if (nameEl) nameEl.setValue(parsedObj.name);
                    }
                    var yamlStr = objectToYaml(parsedObj);
                    yamlEl.setValue(yamlStr);

                }
            }

            return origHandleModalSave.apply(this, arguments);
        };

        s.tab('general', _('General Config'));

        o = s.taboption('general', form.ListValue, 'log_level', _('Log Level'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('silent');
        o.value('error');
        o.value('warning');
        o.value('info');
        o.value('debug');

        o = s.taboption('general', form.ListValue, 'mode', _('Mode'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('global', _('Global Mode'));
        o.value('rule', _('Rule Mode'));
        o.value('direct', _('Direct Mode'));

        o = s.taboption('general', form.ListValue, 'match_process', _('Match Process'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('off');
        o.value('strict');
        o.value('always');

        o = s.taboption('general', form.ListValue, 'outbound_interface', _('Outbound Interface'));
        o.optional = true;
        o.placeholder = _('Unmodified');

        for (const network of networks) {
            if (network.getName() === 'loopback') {
                continue;
            }
            o.value(network.getName());
        }

        o = s.taboption('general', form.ListValue, 'ipv6', 'IPv6');
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('general', form.ListValue, 'quic', _('Allow QUIC'), _('Allow QUIC traffic (UDP port 443). When disabled, QUIC packets are dropped to force fallback to TCP.'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        s.tab('external_control', _('External Control Config'));

        o = s.taboption('external_control', form.Flag, 'ui_internal', _('Use Internal UI'));
        o.rmempty = false;

        o = s.taboption('external_control', form.Value, 'ui_path', _('UI Path'));
        o.placeholder = _('Unmodified');
        o.depends('ui_internal', '0');

        o = s.taboption('external_control', form.Value, 'ui_name', _('UI Name'));
        o.placeholder = _('Unmodified');
        o.depends('ui_internal', '0');

        o = s.taboption('external_control', form.Value, 'ui_url', _('UI Url'));
        o.placeholder = _('Unmodified');
        o.value('https://github.com/Zephyruso/zashboard/releases/latest/download/dist-cdn-fonts.zip', 'Zashboard (CDN Fonts)');
        o.value('https://github.com/Zephyruso/zashboard/releases/latest/download/dist.zip', 'Zashboard');
        o.value('https://github.com/MetaCubeX/metacubexd/archive/refs/heads/gh-pages.zip', 'MetaCubeXD');
        o.value('https://github.com/MetaCubeX/Yacd-meta/archive/refs/heads/gh-pages.zip', 'YACD');
        o.value('https://github.com/MetaCubeX/Razord-meta/archive/refs/heads/gh-pages.zip', 'Razord');
        o.depends('ui_internal', '0');

        o = s.taboption('external_control', form.Value, 'api_listen', _('API Listen'));
        o.datatype = 'ipaddrport(1)';
        o.placeholder = _('Unmodified');

        o = s.taboption('external_control', form.Value, 'api_secret', _('API Secret'));
        o.password = true;
        o.placeholder = _('Unmodified');

        s.tab('inbound', _('Inbound Config'));

        o = s.taboption('inbound', form.ListValue, 'allow_lan', _('Allow Lan'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('inbound', form.Value, 'http_port', _('HTTP Port'));
        o.datatype = 'port';
        o.placeholder = _('Unmodified');

        o = s.taboption('inbound', form.Value, 'socks_port', _('SOCKS Port'));
        o.datatype = 'port';
        o.placeholder = _('Unmodified');

        o = s.taboption('inbound', form.Value, 'mixed_port', _('Mixed Port'));
        o.datatype = 'port';
        o.placeholder = _('Unmodified');

        o = s.taboption('inbound', form.Value, 'redir_port', _('Redirect Port'));
        o.datatype = 'port';
        o.placeholder = _('Unmodified');

        o = s.taboption('inbound', form.Value, 'tproxy_port', _('TPROXY Port'));
        o.datatype = 'port';
        o.placeholder = _('Unmodified');

        o = s.taboption('inbound', form.Flag, 'authentication', _('Overwrite Authentication'));
        o.rmempty = false;

        o = s.taboption('inbound', form.SectionValue, '_authentications', form.TableSection, 'authentication', _('Edit Authentications'));
        o.retain = true;
        o.depends('authentication', '1');

        o.subsection.addremove = true;
        o.subsection.anonymous = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'username', _('Username'));
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'password', _('Password'));
        so.password = true;
        so.rmempty = false;

        s.tab('tun', _('TUN Config'));

        o = s.taboption('tun', form.ListValue, 'tun_enabled', _('Enable'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('tun', form.ListValue, 'tun_enable_tcp', _('Enable TCP'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('tun', form.Value, 'tun_device', _('Device Name'));
        o.placeholder = _('Unmodified');

        o = s.taboption('tun', form.ListValue, 'tun_stack', _('Stack'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('system', 'System');
        o.value('gvisor', 'gVisor');
        o.value('mixed', 'Mixed');

        o = s.taboption('tun', form.Value, 'tun_mtu', _('MTU'));
        o.datatype = 'uinteger';
        o.placeholder = _('Unmodified');

        o = s.taboption('tun', form.ListValue, 'tun_gso', _('GSO'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('tun', form.Flag, 'tun_dns_hijack', _('Overwrite DNS Hijack'));
        o.rmempty = false;

        o = s.taboption('tun', form.DynamicList, 'tun_dns_hijacks', _('Edit DNS Hijacks'));
        o.retain = true;
        o.depends('tun_dns_hijack', '1');
        o.value('tcp://any:53');
        o.value('udp://any:53');

        s.tab('dns2', _('DNS2 Config'));

        o = s.taboption('dns2', form.Flag, 'dns2_enabled', _('Enable DNS2'),
            _('DNS2 takes priority over legacy DNS. Configure upstreams and ordered routing rules below.'));
        o.default = '0';
        o.rmempty = false;

        function dns2Option(kind, name, title, def, datatype, description) {
            var opt = s.taboption('dns2', kind, name, title, description);
            opt.default = def;
            opt.rmempty = false;
            opt.retain = true;
            opt.depends('dns2_enabled', '1');
            if (datatype) opt.datatype = datatype;
            return opt;
        }
        function dns2Heading(name, title) {
            var heading = s.taboption('dns2', form.DummyValue, '_dns2_heading_' + name);
            heading.depends('dns2_enabled', '1');
            heading.render = function(section_id) {
                return E('h3', { id: this.cbid(section_id), 'class': 'cbi-section-title' }, title);
            };
        }
        dns2Heading('basic', _('Basic settings'));
        dns2Option(form.Value, 'dns2_listen', _('DNS Listen'), '[::]:1053', 'ipaddrport(1)');
        dns2Option(form.Flag, 'dns2_ipv6', 'IPv6', '1');
        dns2Heading('upstreams', _('DNS upstreams'));
        dns2Option(form.DynamicList, 'dns2_bootstrap', _('Bootstrap DNS'), ['223.5.5.5'], 'ipaddr');
        o = dns2Option(form.DynamicList, 'dns2_proxy_servers', _('Proxy Server Nameserver'), []);
        o.rmempty = true;
        dns2Option(form.DynamicList, 'dns2_domestic_servers', _('Domestic DNS'), ['223.5.5.5'], null,
            _('Domestic DNS always connects directly and returns real IPs.'));
        o = dns2Option(form.Value, 'dns2_domestic_client_subnet', _('Domestic DNS client subnet'), '', 'or(ipaddr,cidr)',
            _('Optional EDNS Client Subnet (IP or CIDR), for example 203.0.113.0/24. Leave empty to omit.'));
        o.rmempty = true;
        o = dns2Option(form.ListValue, 'dns2_foreign_mode', _('Foreign DNS mode'), 'fakeip');
        o.value('fakeip', _('Fake IP'));
        o.value('real', _('Real IP'));
        o = dns2Option(form.DynamicList, 'dns2_foreign_servers', _('Foreign DNS'), ['1.1.1.1']);
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_foreign_mode: 'real' });
        o = dns2Option(form.Value, 'dns2_foreign_proxy', _('Foreign DNS outbound'), 'DIRECT');
        o.value('DIRECT');
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_foreign_mode: 'real' });
        o = dns2Option(form.Value, 'dns2_foreign_client_subnet', _('Foreign DNS client subnet'), '', 'or(ipaddr,cidr)',
            _('Optional EDNS Client Subnet (IP or CIDR), for example 203.0.113.0/24. Leave empty to omit.'));
        o.rmempty = true;
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_foreign_mode: 'real' });
        o = dns2Option(form.Value, 'dns2_fake_ip_range', _('Fake-IP Range'), '198.18.0.1/16', 'cidr4');
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_foreign_mode: 'fakeip' });
        o = dns2Option(form.Value, 'dns2_fake_ip6_range', _('Fake-IP6 Range'), 'fc00::/18', 'cidr6');
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_foreign_mode: 'fakeip' });
        o = dns2Option(form.Value, 'dns2_fake_ip_ttl', _('Fake-IP TTL'), '1', 'uinteger');
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_foreign_mode: 'fakeip' });
        // Truncate long DNS2 values visually while retaining the full editable value.
        function dns2TableLayout(section) {
            var render = section.render;
            section.render = function() {
                return Promise.resolve(render.apply(this, arguments)).then(function(node) {
                    node.classList.add('nikki-dns2-table');
                    node.querySelectorAll('.td[data-widget="CBI.DummyValue"]').forEach(function(cell) {
                        var preview = E('span', {
                            'class': 'nikki-dns2-preview',
                            title: cell.textContent.trim()
                        }, Array.from(cell.childNodes));
                        cell.replaceChildren(preview);
                    });
                    node.querySelectorAll('.td:not(.cbi-section-actions)').forEach(function(cell) {
                        cell.title = cell.textContent.trim();
                    });
                    node.querySelectorAll('input:not([type="checkbox"])').forEach(function(input) {
                        input.title = input.value;
                    });
                    node.addEventListener('input', function(event) {
                        if (event.target.matches('input:not([type="checkbox"])'))
                            event.target.title = event.target.value;
                    });
                    return node;
                });
            };
        }
        dns2Heading('hosts', _('Hosts settings'));
        dns2Option(form.Flag, 'dns2_use_hosts', _('Use Hosts'), '1');
        o = dns2Option(form.Flag, 'dns2_dnsmasq_hosts', _('Import dnsmasq Hosts'), '1');
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_use_hosts: '1' });
        o = dns2Option(form.DynamicList, 'dns2_hosts_files', _('Hosts files'), []);
        o.rmempty = true;
        o.deps = [];
        o.depends({ dns2_enabled: '1', dns2_use_hosts: '1' });

        o = s.taboption('dns2', form.SectionValue, '_dns2_hosts', form.TableSection, 'dns2_hosts', _('Edit Hosts'));
        o.depends({ dns2_enabled: '1', dns2_use_hosts: '1' });
        o.retain = true;
        o.subsection.anonymous = true;
        o.subsection.addremove = true;
        o.subsection.sortable = true;
        dns2TableLayout(o.subsection);
        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.width = '4rem';
        so.default = '1';
        so.rmempty = false;
        so = o.subsection.option(form.Value, 'domain', _('Domain Name'));
        so.width = '40%';
        so.rmempty = false;
        so = o.subsection.option(form.DynamicList, 'ip', 'IP');
        so.datatype = 'ipaddr';
        so.rmempty = false;

        dns2Heading('cache', _('Cache settings'));
        dns2Option(form.Value, 'dns2_optimistic_cache_ttl', _('Optimistic cache TTL'), '0', 'uinteger');
        dns2Option(form.Value, 'dns2_stale_cache_retention', _('Stale cache retention'), '3600', 'uinteger');
        dns2Option(form.Value, 'dns2_cache_capacity', _('Cache capacity'), '4096', 'min(1)');

        dns2Heading('routing', _('Routing settings'));
        o = s.taboption('dns2', form.SectionValue, '_dns2_rules', form.GridSection, 'dns2_rule', _('DNS2 routing rules'),
            _('Rules match from top to bottom; first match wins. Drag rows to change priority. Foreign DNS follows the selected Fake IP or Real IP setting. Domestic DNS always returns real IPs.'));
        o.depends('dns2_enabled', '1');
        o.retain = true;
        o.subsection.anonymous = true;
        o.subsection.addremove = true;
        o.subsection.sortable = true;
        dns2TableLayout(o.subsection);
        o.subsection.description = _('Combine conditions in one rule: (domain OR rule set) AND query type AND source IP. Empty conditions are ignored. Values within each condition use OR. At least one condition is required.');
        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.width = '4rem';
        so.default = '1';
        so.rmempty = false;
        so.editable = true;
        so = o.subsection.option(form.DynamicList, 'domains', _('Domain Name'));
        so.rmempty = true;
        so = o.subsection.option(form.DynamicList, 'rule_sets', _('Rule Set'));
        so.rmempty = true;
        so = o.subsection.option(form.DynamicList, 'source_ip_cidrs', _('Source IP'));
        so.datatype = 'or(ipaddr,cidr)';
        so.rmempty = true;
        so = o.subsection.option(form.MultiValue, 'query_types', _('Query type'));
        so.rmempty = true;
        ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SOA', 'PTR', 'SRV', 'SVCB', 'HTTPS', 'ANY'].forEach(function(type) {
            so.value(type);
        });
        so.cfgvalue = function(section_id) {
            return L.toArray(uci.get('nikki-rs', section_id, 'query_types'));
        };
        so.write = function(section_id, value) {
            uci.set('nikki-rs', section_id, 'query_types', L.toArray(value));
        };
        so = o.subsection.option(form.Flag, 'invert', _('Invert match'));
        so.rmempty = false;
        so.modalonly = true;
        so = o.subsection.option(form.ListValue, 'target', _('Resolve DNS'));
        so.width = '8rem';
        so.value('direct-dns', _('Domestic DNS'));
        so.value('proxy-dns', _('Foreign DNS'));
        so.value('reject', _('Reject'));
        so.default = 'direct-dns';
        so.rmempty = false;
        so.validate = function(section_id) {
            var hasCondition = ['domains', 'rule_sets', 'source_ip_cidrs', 'query_types'].some(function(name) {
                var option = this.map.lookupOption(name, section_id)[0];
                return L.toArray(option.formvalue(section_id)).some(function(value) {
                    return String(value).trim().length > 0;
                });
            }, this);
            var enabled = this.map.lookupOption('enabled', section_id)[0].formvalue(section_id);
            return enabled !== '1' || hasCondition || _('At least one matching condition is required.');
        };
        so = o.subsection.option(form.ListValue, 'reject_code', _('Reject response'));
        so.value('nxdomain', 'NXDOMAIN');
        so.value('nodata', 'NODATA');
        so.default = 'nxdomain';
        so.depends('target', 'reject');
        so.modalonly = true;

        o = dns2Option(form.ListValue, 'dns2_fallback', _('Unmatched domains'), 'proxy-dns', null,
            _('Used only after every enabled routing rule has been checked.'));
        o.value('direct-dns', _('Domestic DNS'));
        o.value('proxy-dns', _('Foreign DNS'));

        s.tab('dns', _('DNS Config'));

        o = s.taboption('dns', form.ListValue, 'dns_enabled', _('Enable'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('dns', form.Value, 'dns_listen', _('DNS Listen'));
        o.datatype = 'ipaddrport(1)';
        o.placeholder = _('Unmodified');

        o = s.taboption('dns', form.ListValue, 'dns_ipv6', 'IPv6');
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('dns', form.ListValue, 'dns_mode', _('DNS Mode'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('redir-host', 'Redir-Host');
        o.value('fake-ip', 'Fake-IP');

        o = s.taboption('dns', form.Value, 'fake_ip_range', _('Fake-IP Range'));
        o.datatype = 'cidr4';
        o.placeholder = _('Unmodified');

        o = s.taboption('dns', form.Value, 'fake_ip6_range', _('Fake-IP6 Range'));
        o.datatype = 'cidr6';
        o.placeholder = _('Unmodified');

        o = s.taboption('dns', form.Value, 'fake_ip_ttl', _('Fake-IP TTL'));
        o.datatype = 'uinteger';
        o.placeholder = _('Unmodified');

        o = s.taboption('dns', form.ListValue, 'fake_ip_filter_mode', _('Fake-IP Filter Mode'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('blacklist', _('Blacklist'));
        o.value('whitelist', _('Whitelist'));

        o = s.taboption('dns', form.Flag, 'fake_ip_filter', _('Overwrite Fake-IP Filter'));
        o.rmempty = false;

        o = s.taboption('dns', form.DynamicList, 'fake_ip_filters', _('Edit Fake-IP Filters'));
        o.retain = true;
        o.depends('fake_ip_filter', '1');

        o = s.taboption('dns', form.Flag, 'black_filter', _('Overwrite Black Filter'));
        o.rmempty = false;

        o = s.taboption('dns', form.DynamicList, 'black_filters', _('Edit Black Filters'));
        o.retain = true;
        o.depends('black_filter', '1');

        o = s.taboption('dns', form.ListValue, 'dns_respect_rules', _('Respect Rules'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('dns', form.ListValue, 'dns_hosts', _('Use Hosts'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('dns', form.Flag, 'hosts', _('Overwrite Hosts'));
        o.rmempty = false;

        o = s.taboption('dns', form.Flag, 'dnsmasq_hosts', _('Import dnsmasq Hosts'));
        o.rmempty = false;
        o.depends('hosts', '1');

        o = s.taboption('dns', form.SectionValue, '_hosts', form.TableSection, 'hosts', _('Edit Hosts'));
        o.retain = true;
        o.depends('hosts', '1');

        o.subsection.addremove = true;
        o.subsection.anonymous = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'domain_name', _('Domain Name'));
        so.rmempty = false;

        so = o.subsection.option(form.DynamicList, 'ip', 'IP');

        o = s.taboption('dns', form.Flag, 'dns_nameserver', _('Overwrite Nameserver'));
        o.rmempty = false;

        o = s.taboption('dns', form.SectionValue, '_dns_nameservers', form.TableSection, 'nameserver', _('Edit Nameservers'));
        o.retain = true;
        o.depends('dns_nameserver', '1');

        o.subsection.addremove = true;
        o.subsection.anonymous = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.rmempty = false;

        so = o.subsection.option(form.ListValue, 'type', _('Type'));
        so.value('default-nameserver');
        so.value('proxy-server-nameserver');
        so.value('direct-nameserver');
        so.value('nameserver');
        so.value('fallback');

        so = o.subsection.option(form.DynamicList, 'nameserver', _('Nameserver'));

        o = s.taboption('dns', form.Flag, 'dns_nameserver_policy', _('Overwrite Nameserver Policy'));
        o.rmempty = false;

        o = s.taboption('dns', form.SectionValue, '_dns_nameserver_policies', form.TableSection, 'nameserver_policy', _('Edit Nameserver Policies'));
        o.retain = true;
        o.depends('dns_nameserver_policy', '1');

        o.subsection.addremove = true;
        o.subsection.anonymous = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'matcher', _('Matcher'));
        so.rmempty = false;

        so = o.subsection.option(form.DynamicList, 'nameserver', _('Nameserver'));

        o = s.taboption('dns', form.Flag, 'dns_proxy_server_nameserver', _('Overwrite Proxy Server Nameserver'));
        o.rmempty = false;

        o = s.taboption('dns', form.DynamicList, 'dns_proxy_server_nameservers', _('Edit Proxy Server Nameservers'));
        o.retain = true;
        o.depends('dns_proxy_server_nameserver', '1');

        s.tab('sniffer', _('Sniffer Config'));

        o = s.taboption('sniffer', form.ListValue, 'sniffer', _('Enable'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('sniffer', form.ListValue, 'sniffer_sniff_dns_mapping', _('Sniff Redir-Host'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('sniffer', form.ListValue, 'sniffer_sniff_pure_ip', _('Sniff Pure IP'));
        o.optional = true;
        o.placeholder = _('Unmodified');
        o.value('0', _('Disable'));
        o.value('1', _('Enable'));

        o = s.taboption('sniffer', form.Flag, 'sniffer_force_domain_name', _('Overwrite Force Sniff Domain Name'));
        o.rmempty = false;

        o = s.taboption('sniffer', form.DynamicList, 'sniffer_force_domain_names', _('Force Sniff Domain Name'));
        o.retain = true;
        o.depends('sniffer_force_domain_name', '1');

        o = s.taboption('sniffer', form.Flag, 'sniffer_ignore_domain_name', _('Overwrite Ignore Sniff Domain Name'));
        o.rmempty = false;

        o = s.taboption('sniffer', form.DynamicList, 'sniffer_ignore_domain_names', _('Ignore Sniff Domain Name'));
        o.retain = true;
        o.depends('sniffer_ignore_domain_name', '1');

        o = s.taboption('sniffer', form.Flag, 'sniffer_sniff', _('Overwrite Sniff By Protocol'));
        o.rmempty = false;

        o = s.taboption('sniffer', form.SectionValue, '_sniffer_sniffs', form.TableSection, 'sniff', _('Edit Sniff Protocols'));
        o.retain = true;
        o.depends('sniffer_sniff', '1');

        o.subsection.anonymous = true;
        o.subsection.addremove = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.default = 1;
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'protocol', _('Protocol'));
        so.rmempty = false;
        so.value('HTTP');
        so.value('TLS');
        so.value('QUIC');

        so = o.subsection.option(form.DynamicList, 'port', _('Port'));
        so.datatype = 'portrange';

        so = o.subsection.option(form.Flag, 'overwrite_destination', _('Overwrite Destination'));
        so.rmempty = false;

        s.tab('geo', _('GEO Data Config'));

        o = s.taboption('geo', form.Flag, 'overwrite_mmdb', _('Overwrite MMDB Config'));
        o.rmempty = false;

        o = s.taboption('geo', form.Value, 'mmdb', _('MMDB Database File Path (mmdb)'));
        o.placeholder = 'Country.mmdb';
        o.default = 'Country.mmdb';
        o.rmempty = false;
        o.depends('overwrite_mmdb', '1');

        o = s.taboption('geo', form.Value, 'mmdb_download_url', _('MMDB Download URL (mmdb-download-url)'));
        o.placeholder = 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@mihomo-geodata/Country.mmdb';
        o.default = 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@mihomo-geodata/Country.mmdb';
        o.rmempty = false;
        o.depends('overwrite_mmdb', '1');

        o = s.taboption('geo', form.Flag, 'overwrite_geosite', _('Overwrite GeoSite Config'));
        o.rmempty = false;

        o = s.taboption('geo', form.Value, 'geosite', _('GeoSite Database File Path (geosite)'));
        o.placeholder = 'geosite.dat';
        o.default = 'geosite.dat';
        o.rmempty = false;
        o.depends('overwrite_geosite', '1');

        o = s.taboption('geo', form.Value, 'geosite_download_url', _('GeoSite Download URL (geosite-download-url)'));
        o.placeholder = 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@mihomo-geodata/geosite-lite.dat';
        o.default = 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@mihomo-geodata/geosite-lite.dat';
        o.rmempty = false;
        o.depends('overwrite_geosite', '1');

        o = s.taboption('geo', form.Flag, 'overwrite_asn_mmdb', _('Overwrite ASN Database Config'));
        o.rmempty = false;

        o = s.taboption('geo', form.Value, 'asn_mmdb', _('ASN Database File Path (asn-mmdb)'));
        o.placeholder = 'Country-ASN.mmdb';
        o.default = 'Country-ASN.mmdb';
        o.rmempty = false;
        o.depends('overwrite_asn_mmdb', '1');

        o = s.taboption('geo', form.Value, 'asn_mmdb_download_url', _('ASN Database Download URL (asn-mmdb-download-url)'));
        o.placeholder = 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@mihomo-geodata/Country-ASN.mmdb';
        o.default = 'https://cdn.jsdelivr.net/gh/DustinWin/ruleset_geodata@mihomo-geodata/Country-ASN.mmdb';
        o.rmempty = false;
        o.depends('overwrite_asn_mmdb', '1');

        s.tab('rule', _('Rule Config'));

        o = s.taboption('rule', form.Flag, 'rule_provider', _('Append Rule Provider'));
        o.rmempty = false;

        o = s.taboption('rule', form.Flag, 'rule_provider_scheduled_update', _('Scheduled Update Rule Providers'));
        o.default = 0;
        o.depends('rule_provider', '1');

        o = s.taboption('rule', form.Value, 'rule_provider_scheduled_update_cron', _('Scheduled Update Cron'));
        o.default = '0 3 * * *';
        o.rmempty = false;
        o.depends({ rule_provider: '1', rule_provider_scheduled_update: '1' });

        o = s.taboption('rule', form.SectionValue, '_rule_providers', form.GridSection, 'rule_provider', _('Edit Rule Providers'));
        o.retain = true;
        o.depends('rule_provider', '1');

        o.subsection.anonymous = true;
        o.subsection.addremove = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.default = 1;
        so.editable = true;
        so.modalonly = false;
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'name', _('Name'));
        so.rmempty = false;

        so = o.subsection.option(form.ListValue, 'type', _('Type'));
        so.default = 'http';
        so.rmempty = false;
        so.value('http');
        so.value('file');

        so = o.subsection.option(form.Value, 'update', _('Update At'));
        so.modalonly = false;
        so.optional = true;
        so.readonly = true;

        so = o.subsection.option(form.Button, 'update_rule_provider');
        so.editable = true;
        so.inputstyle = 'positive';
        so.inputtitle = _('Update');
        so.modalonly = false;
        so.onclick = function (_, section_id) {
            return nikki.updateRuleProvider(section_id).then(function () {
                window.location.reload();
            });
        };

        so = o.subsection.option(form.Value, 'url', _('Url'));
        so.modalonly = true;
        so.rmempty = false;
        so.depends('type', 'http');

        so = o.subsection.option(form.Value, 'user_agent', _('User Agent'));
        so.optional = true;
        so.modalonly = true;
        so.depends('type', 'http');
        so.value('clash');
        so.value('clash.meta');
        so.value('mihomo');
        so.value('clash-rs');

        so = o.subsection.option(form.Value, 'file_size_limit', _('File Size Limit'));
        so.datatype = 'uinteger';
        so.default = 0;
        so.modalonly = true;
        so.depends('type', 'http');

        so = o.subsection.option(form.FileUpload, 'file_path', _('File Path'));
        so.modalonly = true;
        so.rmempty = false;
        so.root_directory = nikki.ruleProvidersDir;
        so.depends('type', 'file');

        so = o.subsection.option(form.ListValue, 'file_format', _('File Format'));
        so.default = 'yaml';
        so.value('mrs');
        so.value('yaml');
        so.value('text');

        so = o.subsection.option(form.ListValue, 'behavior', _('Behavior'));
        so.default = 'classical';
        so.rmempty = false;
        so.value('classical');
        so.value('domain');
        so.value('ipcidr');

        o = s.taboption('rule', form.Flag, 'rule', _('Append Rule'));
        o.rmempty = false;

        o = s.taboption('rule', form.SectionValue, '_rules', form.TableSection, 'rule', _('Edit Rules'));
        o.retain = true;
        o.depends('rule', '1');

        o.subsection.anonymous = true;
        o.subsection.addremove = true;
        o.subsection.sortable = true;

        so = o.subsection.option(form.Flag, 'enabled', _('Enable'));
        so.default = 1;
        so.rmempty = false;

        so = o.subsection.option(form.Value, 'type', _('Type'));
        so.rmempty = false;
        so.value('RULE-SET', _('Rule Set'));
        so.value('DOMAIN', _('Domain Name'));
        so.value('DOMAIN-SUFFIX', _('Domain Name Suffix'));
        so.value('DOMAIN-WILDCARD', _('Domain Name Wildcard'));
        so.value('DOMAIN-KEYWORD', _('Domain Name Keyword'));
        so.value('DOMAIN-REGEX', _('Domain Name Regex'));
        so.value('IP-CIDR', _('Destination IP'));
        so.value('DST-PORT', _('Destination Port'));
        so.value('PROCESS-NAME', _('Process Name'));
        so.value('GEOSITE', _('Domain Name Geo'));
        so.value('GEOIP', _('Destination IP Geo'));

        so = o.subsection.option(form.Value, 'matcher', _('Matcher'));
        so.rmempty = false;
        so.depends({ 'type': /MATCH/i, '!reverse': true });

        so = o.subsection.option(form.Value, 'node', _('Node'));
        so.default = 'GLOBAL';
        so.value('GLOBAL');
        so.value('DIRECT');
        so.value('REJECT');
        so.value('REJECT-DROP');

        so = o.subsection.option(form.Flag, 'no_resolve', _('No Resolve'));
        so.rmempty = false;
        so.depends('type', /IP-CIDR6?/i);
        so.depends('type', /IP-ASN/i);
        so.depends('type', /GEOIP/i);

        s.tab('ecmp', _('ECMP Optimization'));

        o = s.taboption('ecmp', form.DummyValue, '_ecmp_doc', _('Feature Documentation'));
        o.cfgvalue = function () {
            return E('a', {
                href: ECMP_DOC_URL,
                target: '_blank',
                rel: 'noopener noreferrer'
            }, ECMP_DOC_URL);
        };

        o = s.taboption('ecmp', form.Flag, 'ecmp_global', _('Overwrite ECMP Global Config'),
            _('Override top-level ECMP defaults and probing budgets in the generated profile.'));
        o.default = '0';
        o.rmempty = false;

        function lookupOpt(mapObj, name, section_id) {
            var res = mapObj.lookupOption(name, section_id);
            return (Array.isArray(res) && res.length > 0) ? res[0] : null;
        }

        function getGlobalPortRangeForCheck() {
            var opt = lookupOpt(m, 'ecmp_port_range', 'mixin');
            var val = opt ? opt.formvalue('mixin') : uci.get('nikki-rs', 'mixin', 'ecmp_port_range');
            return parseEcmpPortRange(val || '61000-65535');
        }

        function getGlobalExclusionsForCheck() {
            var enabledOpt = lookupOpt(m, 'ecmp_global', 'mixin');
            var enabled = enabledOpt ? enabledOpt.formvalue('mixin') : uci.get('nikki-rs', 'mixin', 'ecmp_global');
            if (enabled !== '1') return [];
            var opt = lookupOpt(m, 'ecmp_exclude_ports', 'mixin');
            var val = opt ? opt.formvalue('mixin') : uci.get('nikki-rs', 'mixin', 'ecmp_exclude_ports');
            return L.toArray(val);
        }

        o = s.taboption('ecmp', form.Value, 'ecmp_port_range', _('Source Port Range'),
            _('Local source port range for ECMP probing (1024-65535, at least 64 usable ports).'));
        o.default = '61000-65535';
        o.placeholder = '61000-65535';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');
        o.validate = function (section_id, value) {
            var range = parseEcmpPortRange(value);
            if (!range) {
                return _('Invalid port range. Expected start-end with 1024 <= start <= end <= 65535.');
            }
            var exclOpt = lookupOpt(m, 'ecmp_exclude_ports', section_id);
            var exclVal = exclOpt ? exclOpt.formvalue(section_id) : uci.get('nikki-rs', section_id, 'ecmp_exclude_ports');
            var exclusions = parseEcmpExcludePorts(L.toArray(exclVal));
            if (exclusions && countUsableEcmpPorts(range, exclusions) < ECMP_MIN_USABLE_PORTS) {
                return _('At least 64 usable ports are required after excluding ports.');
            }
            return true;
        };

        o = s.taboption('ecmp', form.DynamicList, 'ecmp_exclude_ports', _('Exclude Ports'),
            _('Local source ports or port ranges excluded from ECMP probing, e.g. 62500 or 62000-62010.'));
        o.placeholder = '62000-62010';
        o.retain = true;
        o.depends('ecmp_global', '1');
        o.validate = function (section_id, value) {
            if (value == null || String(value).trim() === '') return true;
            if (!parseEcmpExcludePorts(L.toArray(value))) {
                return _('Invalid port or port range. Expected port (1-65535) or start-end.');
            }
            return true;
        };

        o = s.taboption('ecmp', form.Value, 'ecmp_global_rate', _('Global Probe Rate'),
            _('Maximum global probes per second (1-64).'));
        o.datatype = 'range(1, 64)';
        o.default = '12';
        o.placeholder = '12';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');

        o = s.taboption('ecmp', form.Value, 'ecmp_global_concurrency', _('Global Probe Concurrency'),
            _('Maximum global concurrent probes (1-64).'));
        o.datatype = 'range(1, 64)';
        o.default = '8';
        o.placeholder = '8';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');

        o = s.taboption('ecmp', form.Value, 'ecmp_selected_rate', _('Selected Target Probe Rate'),
            _('Maximum probes per second for currently selected outbounds (1-64).'));
        o.datatype = 'range(1, 64)';
        o.default = '8';
        o.placeholder = '8';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');

        o = s.taboption('ecmp', form.Value, 'ecmp_selected_concurrency', _('Selected Target Concurrency'),
            _('Maximum concurrent probes for currently selected outbounds (1-64).'));
        o.datatype = 'range(1, 64)';
        o.default = '4';
        o.placeholder = '4';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');

        o = s.taboption('ecmp', form.Value, 'ecmp_per_target_rate', _('Per-Target Probe Rate'),
            _('Maximum probes per second per outbound (1-32).'));
        o.datatype = 'range(1, 32)';
        o.default = '2';
        o.placeholder = '2';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');

        o = s.taboption('ecmp', form.Value, 'ecmp_per_target_concurrency', _('Per-Target Concurrency'),
            _('Maximum concurrent probes per outbound (1-32).'));
        o.datatype = 'range(1, 32)';
        o.default = '2';
        o.placeholder = '2';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');

        o = s.taboption('ecmp', form.Value, 'ecmp_cooldown_secs', _('Cooldown Seconds'),
            _('Port reuse cooldown duration in seconds (10-600).'));
        o.datatype = 'range(10, 600)';
        o.default = '125';
        o.placeholder = '125';
        o.rmempty = false;
        o.retain = true;
        o.depends('ecmp_global', '1');

        o = s.taboption('ecmp', form.Flag, 'ecmp_node', _('Enable Node ECMP Config'),
            _('Configure ECMP optimization per proxy node. Disabling an entry explicitly disables ECMP on that node.'));
        o.default = '0';
        o.rmempty = false;

        o = s.taboption('ecmp', form.SectionValue, '_ecmp_nodes', form.GridSection, 'ecmp_node', _('ECMP Node List'),
            _('Scan the selected profile, mixin file, and proxy node config to add nodes. Only ECMP-supported protocols are included; remote providers requiring download are ignored.'));
        o.retain = true;
        o.depends('ecmp_node', '1');

        var ecmpGrid = o.subsection;
        ecmpGrid.anonymous = true;
        ecmpGrid.addremove = true;
        ecmpGrid.sortable = true;
        ecmpGrid.nodescriptions = true;
        ecmpGrid.modaltitle = function (section_id) {
            var tag = uci.get('nikki-rs', section_id, 'tag');
            return tag ? '%s - %s'.format(_('Edit Node ECMP Config'), tag) : _('Edit Node ECMP Config');
        };

        var ecmpGridNode = null;
        var origEcmpGridRender = ecmpGrid.render;
        ecmpGrid.render = function () {
            return Promise.resolve(origEcmpGridRender.apply(this, arguments)).then(function (node) {
                node.classList.add('nikki-dns2-table', 'nikki-ecmp-table');
                node.querySelectorAll('.td[data-widget="CBI.DummyValue"]').forEach(function (cell) {
                    var preview = E('span', {
                        'class': 'nikki-dns2-preview',
                        title: cell.textContent.trim()
                    }, Array.from(cell.childNodes));
                    cell.replaceChildren(preview);
                });
                node.querySelectorAll('.td:not(.cbi-section-actions)').forEach(function (cell) {
                    cell.title = cell.textContent.trim();
                });
                ecmpGridNode = node;
                return node;
            });
        };

        function rerenderEcmpGrid() {
            var oldNode = ecmpGridNode;
            return ecmpGrid.load().then(function () {
                return ecmpGrid.render();
            }).then(function (newNode) {
                if (oldNode && oldNode.parentNode) {
                    oldNode.parentNode.replaceChild(newNode, oldNode);
                }
                ecmpGridNode = newNode;
                m.checkDepends();
            });
        }

        function formatEcmpSource(source) {
            if (source === 'profile') return _('Profile');
            if (source === 'mixin_file') return _('Mixin File');
            if (source === 'proxy_node') return _('Proxy Node Config');
            return source || '';
        }

        function openScanEcmpNodesModal(btn) {
            var mixinFileOpt = lookupOpt(m, 'mixin_file_content', 'mixin');
            var proxyNodeOpt = lookupOpt(m, 'proxy_node', 'mixin');
            var includeMixinFile = (mixinFileOpt ? mixinFileOpt.formvalue('mixin') : uci.get('nikki-rs', 'mixin', 'mixin_file_content')) === '1';
            var includeProxyNode = (proxyNodeOpt ? proxyNodeOpt.formvalue('mixin') : uci.get('nikki-rs', 'mixin', 'proxy_node')) === '1';

            if (btn) {
                btn.disabled = true;
                btn.textContent = _('Scanning...');
            }

            return nikki.scanEcmpNodes(includeMixinFile, includeProxyNode).then(function (res) {
                var scanned = (res && Array.isArray(res.nodes)) ? res.nodes : [];
                if (scanned.length === 0) {
                    ui.showModal(_('Scan & Add ECMP Nodes'), [
                        E('p', {}, _('No ECMP-supported proxy nodes were found in the selected profile, mixin file, or proxy node config.')),
                        E('p', { style: 'opacity: 0.75;' }, _('Supported protocols: %s').format('ss, shadowsocks, http, socks5, anytls, trojan, vmess, vless, ssh, hysteria2 (fixed port), tuic, shadowquic')),
                        E('div', { 'class': 'right' }, [
                            E('button', {
                                type: 'button',
                                'class': 'cbi-button cbi-button-neutral',
                                click: ui.hideModal
                            }, _('Close'))
                        ])
                    ]);
                    return;
                }

                var existingTags = new Set();
                uci.sections('nikki-rs', 'ecmp_node').forEach(function (sec) {
                    if (sec.tag) existingTags.add(sec.tag);
                });

                var selectedTags = new Set();
                var searchQuery = '';

                var summaryEl = E('div', { 'class': 'nikki-ecmp-scan-summary' });
                var listContainer = E('div', { 'class': 'nikki-ecmp-scan-list' });
                var addBtn = E('button', {
                    type: 'button',
                    'class': 'cbi-button cbi-button-positive',
                    disabled: '',
                    click: function () {
                        var toAdd = scanned.filter(function (item) {
                            return selectedTags.has(item.tag) && !existingTags.has(item.tag);
                        });
                        if (toAdd.length === 0) {
                            ui.hideModal();
                            return;
                        }
                        Promise.resolve(ecmpGrid.parse()).catch(function () {}).then(function () {
                            toAdd.forEach(function (item) {
                                var sid = uci.add('nikki-rs', 'ecmp_node');
                                var ecmp = item.ecmp || null;
                                uci.set('nikki-rs', sid, 'enabled', ecmp ? (ecmp.enabled ? '1' : '0') : '1');
                                uci.set('nikki-rs', sid, 'tag', item.tag);
                                if (item.type) uci.set('nikki-rs', sid, 'protocol', item.type);
                                uci.set('nikki-rs', sid, 'mode', ecmp && ecmp.mode === 'observe' ? 'observe' : 'live');
                                uci.set('nikki-rs', sid, 'strategy', ecmp && ecmp.strategy === 'percentile' ? 'percentile' : 'auto');
                                if (ecmp && ecmp.stock) uci.set('nikki-rs', sid, 'stock', String(ecmp.stock));
                                if (ecmp && ecmp.port_range) uci.set('nikki-rs', sid, 'port_range', String(ecmp.port_range));
                                if (ecmp && Array.isArray(ecmp.exclude_ports) && ecmp.exclude_ports.length > 0) {
                                    uci.set('nikki-rs', sid, 'exclude_ports', ecmp.exclude_ports);
                                }
                                var ipVer = (ecmp && (ecmp.ip_version === 'ipv4' || ecmp.ip_version === 'ipv6')) ? ecmp.ip_version : 'auto';
                                uci.set('nikki-rs', sid, 'ip_version', ipVer);
                                uci.set('nikki-rs', sid, 'disable_ipv6_autoflowlabel', (ecmp && ecmp.disable_ipv6_autoflowlabel === false) ? '0' : '1');
                            });
                            ui.hideModal();
                            return rerenderEcmpGrid();
                        });
                    }
                }, _('Add Selected'));

                function getVisibleNodes() {
                    var q = searchQuery.trim().toLowerCase();
                    if (!q) return scanned;
                    return scanned.filter(function (item) {
                        return item.tag.toLowerCase().includes(q) ||
                            (item.type && item.type.toLowerCase().includes(q)) ||
                            formatEcmpSource(item.source).toLowerCase().includes(q);
                    });
                }

                function updateSummaryAndBtn() {
                    var addedCount = scanned.filter(function (item) { return existingTags.has(item.tag); }).length;
                    summaryEl.textContent = _('Found %d supported nodes (%d already added, %d selected)').format(scanned.length, addedCount, selectedTags.size);
                    addBtn.disabled = selectedTags.size === 0;
                    addBtn.textContent = selectedTags.size > 0
                        ? '%s (%d)'.format(_('Add Selected'), selectedTags.size)
                        : _('Add Selected');
                }

                function renderScanList() {
                    var visible = getVisibleNodes();
                    listContainer.replaceChildren();
                    if (visible.length === 0) {
                        listContainer.appendChild(E('div', { 'class': 'nikki-ecmp-scan-empty' }, _('No matching nodes.')));
                        updateSummaryAndBtn();
                        return;
                    }
                    visible.forEach(function (item) {
                        var isAdded = existingTags.has(item.tag);
                        var cb = E('input', {
                            type: 'checkbox',
                            checked: (isAdded || selectedTags.has(item.tag)) ? '' : null,
                            disabled: isAdded ? '' : null
                        });
                        if (!isAdded) {
                            cb.addEventListener('change', function () {
                                if (cb.checked) selectedTags.add(item.tag);
                                else selectedTags.delete(item.tag);
                                updateSummaryAndBtn();
                            });
                        }
                        var badges = [
                            E('span', { 'class': 'nikki-ecmp-badge' }, item.type || '-'),
                            E('span', { 'class': 'nikki-ecmp-badge nikki-ecmp-badge-source' }, formatEcmpSource(item.source))
                        ];
                        if (item.ecmp && item.ecmp.enabled) {
                            badges.push(E('span', { 'class': 'nikki-ecmp-badge nikki-ecmp-badge-ecmp' }, 'ECMP'));
                        }
                        if (isAdded) {
                            badges.push(E('span', { 'class': 'nikki-ecmp-badge nikki-ecmp-badge-added' }, _('Added')));
                        }
                        var row = E('label', {
                            'class': 'nikki-ecmp-scan-row' + (isAdded ? ' is-added' : '')
                        }, [
                            cb,
                            E('span', { 'class': 'nikki-ecmp-scan-tag', title: item.tag }, item.tag),
                            E('span', { 'class': 'nikki-ecmp-scan-badges' }, badges)
                        ]);
                        listContainer.appendChild(row);
                    });
                    updateSummaryAndBtn();
                }

                var searchInput = E('input', {
                    type: 'text',
                    'class': 'cbi-input-text nikki-ecmp-scan-search',
                    placeholder: _('Filter by node tag or protocol...'),
                    input: function (ev) {
                        searchQuery = ev.target.value || '';
                        renderScanList();
                    }
                });

                renderScanList();

                ui.showModal(_('Scan & Add ECMP Nodes'), [
                    E('div', { 'class': 'nikki-ecmp-scan-toolbar' }, [
                        searchInput,
                        E('div', { 'class': 'nikki-ecmp-scan-actions' }, [
                            E('button', {
                                type: 'button',
                                'class': 'cbi-button cbi-button-action',
                                click: function () {
                                    getVisibleNodes().forEach(function (item) {
                                        if (!existingTags.has(item.tag)) selectedTags.add(item.tag);
                                    });
                                    renderScanList();
                                }
                            }, _('Select All')),
                            E('button', {
                                type: 'button',
                                'class': 'cbi-button cbi-button-neutral',
                                click: function () {
                                    getVisibleNodes().forEach(function (item) {
                                        selectedTags.delete(item.tag);
                                    });
                                    renderScanList();
                                }
                            }, _('Deselect All'))
                        ])
                    ]),
                    summaryEl,
                    listContainer,
                    E('div', { 'class': 'right nikki-ecmp-scan-footer' }, [
                        E('button', {
                            type: 'button',
                            'class': 'cbi-button cbi-button-neutral',
                            click: ui.hideModal
                        }, _('Cancel')),
                        ' ',
                        addBtn
                    ])
                ]);
            }).catch(function (err) {
                ui.showModal(_('Scan & Add ECMP Nodes'), [
                    E('p', {}, _('Failed to scan nodes: %s').format(err && err.message ? err.message : String(err))),
                    E('div', { 'class': 'right' }, [
                        E('button', {
                            type: 'button',
                            'class': 'cbi-button cbi-button-neutral',
                            click: ui.hideModal
                        }, _('Close'))
                    ])
                ]);
            }).finally(function () {
                if (btn) {
                    btn.disabled = false;
                    btn.textContent = _('Scan & Add Nodes');
                }
            });
        }

        ecmpGrid.renderSectionAdd = function () {
            var btn = E('button', {
                type: 'button',
                'class': 'cbi-button cbi-button-add',
                click: function (ev) {
                    ev.preventDefault();
                    openScanEcmpNodesModal(btn);
                }
            }, _('Scan & Add Nodes'));
            return E('div', { 'class': 'cbi-section-create' }, [btn]);
        };

        so = ecmpGrid.option(form.Flag, 'enabled', _('Enable'));
        so.width = '8%';
        so.default = '1';
        so.editable = true;
        so.rmempty = false;

        so = ecmpGrid.option(form.Value, 'tag', _('Node Tag'));
        so.width = '24%';
        so.rmempty = false;
        so.readonly = true;

        so = ecmpGrid.option(form.DummyValue, 'protocol', _('Protocol'));
        so.width = '16%';
        so.cfgvalue = function (section_id) {
            return uci.get('nikki-rs', section_id, 'protocol') || '-';
        };

        so = ecmpGrid.option(form.ListValue, 'mode', _('Mode'));
        so.width = '14%';
        so.default = 'live';
        so.rmempty = false;
        so.value('live', _('Live'));
        so.value('observe', _('Observe'));

        so = ecmpGrid.option(form.ListValue, 'strategy', _('Strategy'));
        so.width = '16%';
        so.default = 'auto';
        so.rmempty = false;
        so.value('auto', _('Auto'));
        so.value('percentile', _('Percentile'));

        so = ecmpGrid.option(form.Value, 'stock', _('Target Stock'),
            _('Target number of qualified preferred source ports (4-128). Leave empty to use protocol default (TCP 16 / QUIC 4).'));
        so.modalonly = true;
        so.optional = true;
        so.datatype = 'range(4, 128)';
        so.placeholder = _('Auto');
        so.validate = function (section_id, value) {
            if (value == null || String(value).trim() === '') return true;
            var num = parseInt(value, 10);
            if (isNaN(num) || num < 4 || num > 128) {
                return _('Target stock must be between 4 and 128.');
            }
            var prOpt = lookupOpt(this.map, 'port_range', section_id);
            var prVal = prOpt ? prOpt.formvalue(section_id) : uci.get('nikki-rs', section_id, 'port_range');
            var range = (prVal && String(prVal).trim() !== '') ? parseEcmpPortRange(prVal) : getGlobalPortRangeForCheck();
            var epOpt = lookupOpt(this.map, 'exclude_ports', section_id);
            var epVal = epOpt ? epOpt.formvalue(section_id) : uci.get('nikki-rs', section_id, 'exclude_ports');
            var mergedExcl = parseEcmpExcludePorts(getGlobalExclusionsForCheck().concat(L.toArray(epVal)));
            if (range && mergedExcl) {
                var usable = countUsableEcmpPorts(range, mergedExcl);
                if (num > usable) {
                    return _('Target stock exceeds usable ports (%d).').format(usable);
                }
            }
            return true;
        };

        so = ecmpGrid.option(form.ListValue, 'ip_version', _('IP Version'));
        so.modalonly = true;
        so.default = 'auto';
        so.rmempty = false;
        so.value('auto', _('Auto'));
        so.value('ipv4', 'IPv4');
        so.value('ipv6', 'IPv6');

        so = ecmpGrid.option(form.Value, 'port_range', _('Source Port Range'),
            _('Override global source port range for this node (1024-65535, at least 64 usable ports). Leave empty to inherit global setting.'));
        so.modalonly = true;
        so.optional = true;
        so.placeholder = _('Inherit global');
        so.validate = function (section_id, value) {
            if (value == null || String(value).trim() === '') return true;
            var range = parseEcmpPortRange(value);
            if (!range) {
                return _('Invalid port range. Expected start-end with 1024 <= start <= end <= 65535.');
            }
            var epOpt = lookupOpt(this.map, 'exclude_ports', section_id);
            var epVal = epOpt ? epOpt.formvalue(section_id) : uci.get('nikki-rs', section_id, 'exclude_ports');
            var mergedExcl = parseEcmpExcludePorts(getGlobalExclusionsForCheck().concat(L.toArray(epVal)));
            if (mergedExcl && countUsableEcmpPorts(range, mergedExcl) < ECMP_MIN_USABLE_PORTS) {
                return _('At least 64 usable ports are required after excluding ports.');
            }
            return true;
        };

        so = ecmpGrid.option(form.DynamicList, 'exclude_ports', _('Exclude Ports'),
            _('Additional local source ports or ranges to exclude for this node (appended to global exclusions).'));
        so.modalonly = true;
        so.optional = true;
        so.placeholder = '62000-62010';
        so.validate = function (section_id, value) {
            if (value == null || String(value).trim() === '') return true;
            if (!parseEcmpExcludePorts(L.toArray(value))) {
                return _('Invalid port or port range. Expected port (1-65535) or start-end.');
            }
            return true;
        };

        so = ecmpGrid.option(form.Flag, 'disable_ipv6_autoflowlabel', _('Disable IPv6 Auto FlowLabel'),
            _('Disable Linux IPv6 automatic flow label so ECMP hashing stays stable across source ports (recommended).'));
        so.modalonly = true;
        so.default = '1';
        so.rmempty = false;

        s.tab('mixin_file_content', _('Mixin File Content'));

        o = s.taboption('mixin_file_content', form.Flag, 'mixin_file_content', _('Enable'), _('Please go to the editor tab to edit the file for mixin'));
        o.rmempty = false;

        return m.render().then(function(node) {
            node.prepend(E('style', {}, `
                .nikki-dns2-table .table {
                    width: 100%;
                    table-layout: fixed;
                }
                .nikki-dns2-table .table > * > .tr > .td,
                .nikki-dns2-table .table > * > .tr > .th {
                    min-width: 0;
                    white-space: nowrap !important;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .nikki-dns2-table .nikki-dns2-preview {
                    display: block;
                    max-width: 100%;
                    white-space: nowrap !important;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .nikki-dns2-table .cbi-section-actions {
                    width: 10rem;
                    overflow: visible !important;
                }
                .nikki-dns2-table .td input:not([type="checkbox"]),
                .nikki-dns2-table .td select,
                .nikki-dns2-table .td .cbi-value-field,
                .nikki-dns2-table .td .cbi-dynlist,
                .nikki-dns2-table .td .cbi-dynlist > .item,
                .nikki-dns2-table .td .cbi-dropdown {
                    min-width: 0;
                    max-width: 100%;
                    box-sizing: border-box;
                }
                .nikki-dns2-table .td input:not([type="checkbox"]) {
                    text-overflow: ellipsis;
                }
                .nikki-dns2-table .td .cbi-dynlist > .item {
                    display: flex;
                    flex-wrap: nowrap;
                    overflow: hidden;
                }
                .nikki-dns2-table .td .cbi-dynlist > .item > span {
                    min-width: 0;
                    white-space: nowrap !important;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                #cbi-nikki-rs-mixin-_ecmp_nodes > .cbi-value-field {
                    min-width: 0;
                    max-width: 100%;
                    overflow-x: auto;
                }
                .nikki-ecmp-table {
                    width: 100%;
                    max-width: 100%;
                    overflow-x: auto;
                    box-sizing: border-box;
                }
                .nikki-ecmp-table .table {
                    width: 100%;
                    max-width: 100%;
                    table-layout: fixed;
                }
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-titles > .th:nth-child(1),
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-row > .td:nth-child(1) {
                    width: 8% !important;
                }
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-titles > .th:nth-child(2),
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-row > .td:nth-child(2) {
                    width: 24% !important;
                }
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-titles > .th:nth-child(3),
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-row > .td:nth-child(3) {
                    width: 16% !important;
                }
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-titles > .th:nth-child(4),
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-row > .td:nth-child(4) {
                    width: 14% !important;
                }
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-titles > .th:nth-child(5),
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-row > .td:nth-child(5) {
                    width: 16% !important;
                }
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-titles > .th.cbi-section-actions,
                .nikki-ecmp-table .cbi-section-table .cbi-section-table-row > .td.cbi-section-actions {
                    width: 22% !important;
                }
                .nikki-ecmp-scan-toolbar {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 0.5rem;
                    align-items: center;
                    margin-bottom: 0.5rem;
                }
                .nikki-ecmp-scan-search {
                    flex: 1 1 12rem;
                    min-width: 10rem;
                }
                .nikki-ecmp-scan-actions {
                    display: flex;
                    gap: 0.4rem;
                }
                .nikki-ecmp-scan-summary {
                    font-size: 0.85em;
                    opacity: 0.8;
                    margin-bottom: 0.5rem;
                }
                .nikki-ecmp-scan-list {
                    max-height: 50vh;
                    overflow-y: auto;
                    border: 1px solid rgba(128, 128, 128, 0.3);
                    border-radius: 4px;
                    margin-bottom: 0.75rem;
                }
                .nikki-ecmp-scan-empty {
                    padding: 1rem;
                    text-align: center;
                    opacity: 0.7;
                }
                .nikki-ecmp-scan-row {
                    display: flex;
                    align-items: center;
                    gap: 0.5rem;
                    padding: 0.45rem 0.65rem;
                    border-bottom: 1px solid rgba(128, 128, 128, 0.15);
                    cursor: pointer;
                    margin: 0;
                }
                .nikki-ecmp-scan-row:last-child {
                    border-bottom: none;
                }
                .nikki-ecmp-scan-row:hover:not(.is-added) {
                    background: rgba(128, 128, 128, 0.08);
                }
                .nikki-ecmp-scan-row.is-added {
                    opacity: 0.6;
                    cursor: default;
                }
                .nikki-ecmp-scan-tag {
                    flex: 1 1 auto;
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-weight: 500;
                }
                .nikki-ecmp-scan-badges {
                    display: flex;
                    flex-shrink: 0;
                    gap: 0.3rem;
                    align-items: center;
                }
                .nikki-ecmp-badge {
                    display: inline-block;
                    font-size: 0.78em;
                    padding: 0.1rem 0.4rem;
                    border-radius: 3px;
                    border: 1px solid rgba(128, 128, 128, 0.35);
                    background: rgba(128, 128, 128, 0.1);
                    white-space: nowrap;
                }
                .nikki-ecmp-badge-ecmp {
                    border-color: rgba(46, 160, 67, 0.5);
                    background: rgba(46, 160, 67, 0.15);
                }
                .nikki-ecmp-badge-added {
                    border-color: rgba(128, 128, 128, 0.45);
                    opacity: 0.85;
                }
                .nikki-ecmp-scan-footer {
                    margin-top: 0.5rem;
                }
            `));
            return node;
        });
    }
});