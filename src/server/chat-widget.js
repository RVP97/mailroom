// Mailroom's website chat widget (src/server/chat.ts). Served as /chat/<key>.js, which calls
// mailroomChat with the widget's settings. Plain JavaScript in a shadow root: no dependencies,
// nothing global but window.MailroomChat, and the page's CSS can't reach it.

// biome-ignore lint/correctness/noUnusedVariables: called by the script /chat/<key>.js serves
function mailroomChat(c) {
	var KEY = c.key;
	var registry = (window.__mailroomChats = window.__mailroomChats || {});
	if (registry[KEY]) return;
	registry[KEY] = true;

	// ── Language ───────────────────────────────────────────────────────────────

	var LANG = c.language === "es" ? "es" : "en";
	var ES = {
		Today: "Hoy",
		Yesterday: "Ayer",
		"Open chat": "Abrir chat",
		"Close chat": "Cerrar chat",
		Dismiss: "Descartar",
		"Drop to send": "Suelte para enviar",
		"Write a message…": "Escriba un mensaje…",
		Message: "Mensaje",
		"Attach a file": "Adjuntar un archivo",
		"Chats are deleted {x} after the last message.":
			"Los chats se borran {x} después del último mensaje.",
		"a year": "un año",
		" years": " años",
		"a month": "un mes",
		" months": " meses",
		" days": " días",
		"Uploading…": "Subiendo…",
		"Not sent": "No se envió",
		Retry: "Reintentar",
		"Sending…": "Enviando…",
		"Your name": "Su nombre",
		"Your email": "Su correo",
		"you@example.com": "usted@ejemplo.com",
		Start: "Empezar",
		Save: "Guardar",
		"Leave your email so we can reply even if you leave this page.":
			"Déjenos su correo para responderle aunque salga de esta página.",
		"Get our reply by email too, in case you leave:":
			"Reciba también nuestra respuesta por correo, por si sale:",
		"No thanks": "No, gracias",
		"That doesn't look like an email address.": "Ese correo no parece válido.",
		"We'll email you at ": "Le escribiremos a ",
		" if you leave.": " si sale.",
		"Start a new conversation": "Empezar otra conversación",
		"Change my email": "Cambiar mi correo",
		"Get replies by email": "Recibir respuestas por correo",
		"Email ": "Escribir a ",
		"Sent a file": "Envió un archivo",
		"Something went wrong": "Algo falló; intente de nuevo",
		"Couldn't load the robot check": "No se pudo cargar la verificación",
		"The robot check took too long; try again":
			"La verificación tardó demasiado; intente de nuevo",
		"We couldn't check you're not a robot; try again":
			"No pudimos verificar que no es un robot; intente de nuevo",
		"Files up to {x} MB, please.": "Archivos de hasta {x} MB, por favor.",
		"This chat doesn't take files.": "Este chat no recibe archivos.",
		"Reconnecting…": "Reconectando…",
		"You're offline": "Está sin conexión",
		"This chat has ended": "Este chat terminó",
		"How did we do?": "¿Cómo lo atendimos?",
		Terrible: "Muy mal",
		Bad: "Mal",
		Okay: "Regular",
		Good: "Bien",
		Great: "Excelente",
		"Thanks for your rating!": "¡Gracias por su calificación!",
		"Anything else to tell us?": "¿Algo más que quiera decirnos?",
		Send: "Enviar",
		"Write again to reopen it, or:": "Escriba de nuevo para reabrirlo, o bien:",
		"Start a new chat": "Empezar otro chat",
		"End chat": "Terminar el chat",
		"Hide chat": "Ocultar el chat",
		"Minimize chat": "Minimizar el chat",
		"More options": "Más opciones",
		"Download transcript": "Descargar la conversación",
		"Past conversations": "Conversaciones anteriores",
		"Your conversations": "Sus conversaciones",
		Back: "Volver",
		"Loading…": "Cargando…",
		"No other conversations yet": "Aún no hay otras conversaciones",
		Ended: "Terminada",
		Open: "Abierta",
		"This one": "Esta",
		You: "Usted",
		Conversation: "Conversación",
		"New conversation": "Nueva conversación",
		Seen: "Visto",
		"Talk to a person": "Hablar con una persona",
		"Replies in a few minutes": "Responde en unos minutos",
		"Replies in under an hour": "Responde en menos de una hora",
		"Replies in a few hours": "Responde en unas horas",
		"Replies within a day": "Responde en un día",
		"Back today at {t}": "Volvemos hoy a las {t}",
		"Back tomorrow at {t}": "Volvemos mañana a las {t}",
		"Back {day} at {t}": "Volvemos el {day} a las {t}",
		Newsletter: "Boletín",
		Subscribe: "Suscribirme",
		Unsubscribe: "Cancelar la suscripción",
		"Latest issue": "El número más reciente",
		"All issues": "Todos los números",
		"You're subscribed as {x}.": "Está suscrito como {x}.",
		"You're not subscribed yet.": "Aún no está suscrito.",
		"Subscribe as {x}": "Suscribirme como {x}",
		"Check your inbox to confirm.": "Revise su correo para confirmar.",
		"You're unsubscribed. Come back any time.": "Canceló su suscripción. Vuelva cuando quiera.",
		"Done! You're subscribed.": "¡Listo! Ya está suscrito.",
		"Chat with us": "Chatee con nosotros",
		Close: "Cerrar",
		"While you wait, these may help:": "Mientras tanto, esto puede ayudarle:",
		"All help articles": "Todos los artículos de ayuda",
		"Help center": "Centro de ayuda",
		Messages: "Mensajes",
		Help: "Ayuda",
		"Search for help…": "Buscar ayuda…",
		"No articles found": "No se encontraron artículos",
		"Open full page": "Abrir página completa",
		"Still need help? Send us a message": "¿Aún necesita ayuda? Escríbanos",
		News: "Novedades",
		"What’s new": "Novedades",
		"No updates yet.": "Aún no hay novedades.",
		investigating: "Investigando",
		identified: "Identificado",
		monitoring: "Monitoreando",
		resolved: "Resuelto",
	};
	/** The server's errors, by code (its messages are in English). */
	var ES_ERRORS = {
		rate_limit_exceeded: "Va muy rápido; espere un momento.",
		chat_busy: "Ahora no podemos tomar más chats; intente más tarde.",
		unknown_chat: "Este chat terminó; empiece otro.",
		identity_required: "Inicie sesión para chatear con nosotros.",
		invalid_identity: "No pudimos confirmar su sesión; recargue la página.",
		turnstile_failed: "No pudimos verificar que no es un robot; intente de nuevo",
		origin_not_allowed: "Este sitio no puede usar este chat.",
		chat_off: "El chat está apagado.",
		too_large: "Ese archivo es muy grande.",
		files_off: "Este chat no recibe archivos.",
		file_kind: "Este chat no recibe ese tipo de archivo.",
		file_refused: "Ese archivo no se puede enviar.",
	};
	function T(s) {
		return (LANG === "es" && ES[s]) || s;
	}

	// ── Small helpers ──────────────────────────────────────────────────────────

	var STORE = "mailroom-chat:" + KEY;
	function load() {
		try {
			return JSON.parse(localStorage.getItem(STORE) || "{}") || {};
		} catch (_) {
			return {};
		}
	}
	function save(patch) {
		var s = load();
		for (var k in patch) s[k] = patch[k];
		try {
			localStorage.setItem(STORE, JSON.stringify(s));
		} catch (_) {}
		return s;
	}
	function uuid() {
		if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
		return "x" + Date.now().toString(36) + Math.random().toString(36).slice(2);
	}
	function h(tag, attrs, kids) {
		var el = document.createElement(tag);
		if (attrs)
			for (var k in attrs) {
				var v = attrs[k];
				if (v == null || v === false) continue;
				if (k === "class") el.className = v;
				else if (k === "text") el.textContent = v;
				else if (k === "html") el.innerHTML = v;
				else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
				else el.setAttribute(k, v === true ? "" : v);
			}
		if (kids)
			for (var i = 0; i < kids.length; i++)
				if (kids[i] != null)
					el.appendChild(
						typeof kids[i] === "string" ? document.createTextNode(kids[i]) : kids[i],
					);
		return el;
	}
	function svg(path, size) {
		return (
			'<svg viewBox="0 0 24 24" width="' +
			(size || 20) +
			'" height="' +
			(size || 20) +
			'" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
			path +
			"</svg>"
		);
	}
	var ICON = {
		chat: '<path d="M21 12a8 8 0 0 1-11.8 7L4 20.5l1.4-4.6A8 8 0 1 1 21 12Z"/>',
		close: '<path d="M18 6 6 18M6 6l12 12"/>',
		down: '<path d="m6 9 6 6 6-6"/>',
		send: '<path d="M12 19V5M5 12l7-7 7 7"/>',
		clip: '<path d="m21.4 11.6-8.5 8.5a5.5 5.5 0 0 1-7.8-7.8l8.5-8.5a3.7 3.7 0 0 1 5.2 5.2l-8.5 8.5a1.8 1.8 0 0 1-2.6-2.6l7.8-7.8"/>',
		file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>',
		more: '<circle cx="5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="19" cy="12" r="1.2"/>',
		mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
		plus: '<path d="M12 5v14M5 12h14"/>',
		retry: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
		check: '<path d="M20 6 9 17l-5-5"/>',
		message:
			'<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/><path d="M8 9h8M8 13h5"/>',
		help: '<circle cx="12" cy="12" r="9"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
		headset:
			'<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><path d="M21 15a2 2 0 0 1-2 2h-1v-6h1a2 2 0 0 1 2 2ZM3 15a2 2 0 0 0 2 2h1v-6H5a2 2 0 0 0-2 2Z"/><path d="M18 17v1a3 3 0 0 1-3 3h-3"/>',
		sparkle:
			'<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z"/>',
		hand: '<path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0"/>',
		back: '<path d="m15 18-6-6 6-6"/>',
		end: '<circle cx="12" cy="12" r="9"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
		download: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/>',
		history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
	};
	/** The rating's five faces, worst first. */
	var FACES = [
		["😞", "Terrible"],
		["🙁", "Bad"],
		["😐", "Okay"],
		["🙂", "Good"],
		["😍", "Great"],
	];
	function fmtTime(at) {
		try {
			return new Date(at).toLocaleTimeString(LANG === "es" ? "es-MX" : [], {
				hour: "numeric",
				minute: "2-digit",
			});
		} catch (_) {
			return "";
		}
	}
	function fmtDay(at) {
		var d = new Date(at);
		var today = new Date();
		var y = new Date();
		y.setDate(today.getDate() - 1);
		if (d.toDateString() === today.toDateString()) return T("Today");
		if (d.toDateString() === y.toDateString()) return T("Yesterday");
		return d.toLocaleDateString(LANG === "es" ? "es-MX" : [], {
			weekday: "long",
			month: "short",
			day: "numeric",
		});
	}
	function fmtSize(n) {
		if (n < 1024) return n + " B";
		if (n < 1048576) return Math.round(n / 1024) + " KB";
		return (n / 1048576).toFixed(1) + " MB";
	}
	function initial(s) {
		return ((s || "?").trim()[0] || "?").toUpperCase();
	}
	/**
	 * Text with its Markdown shown, safely (DOM nodes, never HTML): fenced ```code``` blocks,
	 * ### headings, `inline code`, **bold**, *italic*, [label](url), bare http(s) links, and
	 * "- " at a line's start as "• ". The same rules as replyParts in src/lib/reply-markdown.ts
	 * (no lookbehind: old Safari can't parse it).
	 */
	function linkify(raw) {
		var frag = document.createDocumentFragment();
		var re =
			/`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*\n]+)\*\*|(^|[^\w*])\*([^*\s][^*\n]*)\*(?![\w*])|(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/gm;
		function appendInline(target, text) {
			var last = 0;
			var m;
			re.lastIndex = 0;
			function plain(s) {
				if (s) target.appendChild(document.createTextNode(s));
			}
			function link(label, href) {
				target.appendChild(
					h("a", {
						href: href,
						target: "_blank",
						rel: "noopener noreferrer nofollow",
						text: label,
					}),
				);
			}
			function appendBold(s) {
				var codeRe = /`([^`\n]+)`/g;
				var clast = 0;
				var cm;
				while ((cm = codeRe.exec(s))) {
					if (cm.index > clast)
						target.appendChild(h("strong", { text: s.slice(clast, cm.index) }));
					target.appendChild(h("strong", {}, [h("code", { text: cm[1] })]));
					clast = cm.index + cm[0].length;
				}
				if (clast < s.length) target.appendChild(h("strong", { text: s.slice(clast) }));
			}
			while ((m = re.exec(text))) {
				plain(text.slice(last, m.index));
				if (m[1]) target.appendChild(h("code", { text: m[1] }));
				else if (m[2] && m[3]) link(m[2], m[3]);
				else if (m[4]) appendBold(m[4]);
				else if (m[6]) {
					plain(m[5]);
					target.appendChild(h("em", { text: m[6] }));
				} else if (m[7]) link(m[7], m[7]);
				last = m.index + m[0].length;
			}
			plain(text.slice(last));
		}
		function appendSection(sec, trimLead, trimTrail) {
			var s = sec;
			if (trimLead) s = s.replace(/^\r?\n+/, "");
			if (trimTrail) s = s.replace(/\r?\n+$/, "");
			if (!s) return;
			var lines = s.split("\n");
			var buf = [];
			var afterHeading = false;
			function flush(stripTrail, stripLead) {
				var chunk = buf.join("\n");
				buf = [];
				if (stripLead) chunk = chunk.replace(/^\r?\n+/, "");
				if (stripTrail) chunk = chunk.replace(/\r?\n+$/, "");
				if (!chunk) return;
				appendInline(frag, chunk.replace(/^(\s*)-\s+/gm, "$1• "));
			}
			for (var i = 0; i < lines.length; i++) {
				var hm = /^(#{1,4})\s+(.+?)\s*$/.exec(lines[i]);
				if (hm) {
					flush(true, afterHeading);
					var hd = h("div", { class: "mh" });
					appendInline(hd, hm[2]);
					frag.appendChild(hd);
					afterHeading = true;
				} else {
					buf.push(lines[i]);
				}
			}
			flush(false, afterHeading);
		}
		var norm = raw.replace(/\r\n/g, "\n");
		var fenceRe = /^```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)\n```[ \t]*(?:\n|$)/gm;
		var flast = 0;
		var fm;
		var hasFence = false;
		while ((fm = fenceRe.exec(norm))) {
			hasFence = true;
			if (fm.index > flast) appendSection(norm.slice(flast, fm.index), flast > 0, true);
			frag.appendChild(h("pre", {}, [h("code", { text: fm[2] })]));
			flast = fm.index + fm[0].length;
		}
		if (flast < norm.length) appendSection(norm.slice(flast), hasFence, false);
		return frag;
	}
	/** Black or white, whichever reads better on the accent. */
	function onColor(hex) {
		var n = parseInt(hex.slice(1), 16);
		var r = (n >> 16) & 255,
			g = (n >> 8) & 255,
			b = n & 255;
		var l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
		return l > 0.62 ? "#111827" : "#ffffff";
	}

	// ── Styles ─────────────────────────────────────────────────────────────────

	function css(cfg) {
		var side = cfg.position === "left" ? "left" : "right";
		var x = (cfg.offset_x == null ? 20 : cfg.offset_x) + "px";
		var y = (cfg.offset_y == null ? 20 : cfg.offset_y) + "px";
		return (
			":host{all:initial}" +
			"*,*::before,*::after{box-sizing:border-box}" +
			".root{--accent:" +
			cfg.color +
			";--on-accent:" +
			onColor(cfg.color) +
			";" +
			"--bg:#ffffff;--panel:#ffffff;--soft:#f3f4f6;--soft2:#e9eaee;--text:#111827;--muted:#6b7280;--line:rgba(17,24,39,.08);--shadow:0 24px 64px -12px rgba(17,24,39,.28),0 4px 16px rgba(17,24,39,.08);" +
			"font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:15px;line-height:1.45;color:var(--text);-webkit-font-smoothing:antialiased;}" +
			".root.dark{--bg:#111318;--panel:#16181e;--soft:#22252d;--soft2:#2b2f38;--text:#f3f4f6;--muted:#9ca3af;--line:rgba(255,255,255,.08);--shadow:0 24px 64px -12px rgba(0,0,0,.6),0 4px 16px rgba(0,0,0,.4)}" +
			"button,input,textarea{font:inherit;color:inherit}" +
			"button{cursor:pointer;border:0;background:none;padding:0}" +
			":focus-visible{outline:2px solid var(--accent);outline-offset:2px}" +
			// Launcher
			".launcher{position:fixed;" +
			side +
			":" +
			x +
			";bottom:" +
			y +
			";z-index:2147483000;display:flex;align-items:center;justify-content:center;gap:8px;height:56px;min-width:56px;border-radius:28px;background:var(--accent);color:var(--on-accent);box-shadow:0 8px 24px -6px rgba(17,24,39,.35),0 2px 6px rgba(17,24,39,.12);transition:transform .2s cubic-bezier(.2,.8,.2,1),box-shadow .2s}" +
			".launcher:hover{transform:scale(1.05)}.launcher:active{transform:scale(.97)}" +
			".launcher.label{padding:0 20px 0 16px;font-weight:600;font-size:15px}" +
			".launcher .ic{display:grid;place-items:center;width:26px;height:26px;position:relative}" +
			".launcher .ic span{position:absolute;inset:0;display:grid;place-items:center;transition:transform .25s cubic-bezier(.2,.8,.2,1),opacity .2s}" +
			".launcher .ic .b{opacity:0;transform:rotate(-90deg) scale(.6)}" +
			".open .launcher .ic .a{opacity:0;transform:rotate(90deg) scale(.6)}.open .launcher .ic .b{opacity:1;transform:none}" +
			".open .launcher.label{padding:0;width:56px}.open .launcher.label .lt{display:none}" +
			".badge{position:absolute;top:-4px;" +
			(side === "right" ? "right" : "left") +
			":-4px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:#ef4444;color:#fff;font-size:12px;font-weight:700;display:none;align-items:center;justify-content:center;box-shadow:0 0 0 2px var(--bg)}" +
			".badge.on{display:flex}" +
			// Nudge (a new reply while closed)
			".nudge{position:fixed;" +
			side +
			":" +
			x +
			";bottom:calc(" +
			y +
			" + 68px);z-index:2147483000;width:min(320px,calc(100vw - 32px));background:var(--panel);color:var(--text);border-radius:14px;box-shadow:var(--shadow);padding:14px 16px;display:none;gap:10px;align-items:flex-start;text-align:left;animation:pop .25s cubic-bezier(.2,.8,.2,1)}" +
			".nudge.on{display:flex}.nudge .who{font-size:13px;font-weight:600}.nudge .what{font-size:14px;color:var(--muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}" +
			".nudge .x{position:absolute;top:6px;" +
			(side === "right" ? "right" : "left") +
			":6px;color:var(--muted);width:24px;height:24px;border-radius:6px;display:grid;place-items:center}.nudge .x:hover{background:var(--soft)}" +
			// Panel
			".panel{position:fixed;" +
			side +
			":" +
			x +
			";bottom:calc(" +
			y +
			" + 72px);z-index:2147483000;width:380px;height:min(640px,calc(100vh - " +
			(parseInt(y, 10) + 96) +
			"px));max-height:calc(100vh - 32px);background:var(--panel);border-radius:18px;box-shadow:var(--shadow);display:flex;flex-direction:column;overflow:hidden;transform-origin:bottom " +
			side +
			";opacity:0;transform:translateY(12px) scale(.96);pointer-events:none;visibility:hidden;transition:opacity .2s ease,transform .25s cubic-bezier(.2,.8,.2,1),visibility 0s .25s}" +
			".open .panel{opacity:1;transform:none;pointer-events:auto;visibility:visible;transition:opacity .2s ease,transform .25s cubic-bezier(.2,.8,.2,1)}" +
			"@media (max-width:480px){.panel{inset:0;width:100%;height:100%;max-height:none;border-radius:0;bottom:0;" +
			side +
			":0}.open .launcher{display:none}.nudge{" +
			side +
			":12px}}" +
			"@media (prefers-reduced-motion:reduce){.panel,.launcher,.launcher .ic span{transition:none!important}.nudge,.msg{animation:none!important}}" +
			// Header
			".head{background:var(--accent);color:var(--on-accent);padding:16px 12px 16px 16px;display:flex;align-items:center;gap:12px;flex:none;padding-top:max(16px,env(safe-area-inset-top))}" +
			".logo{width:40px;height:40px;border-radius:12px;background:rgba(255,255,255,.18);display:grid;place-items:center;font-weight:700;font-size:17px;flex:none;overflow:hidden}" +
			".logo img{width:100%;height:100%;object-fit:cover}" +
			".ht{min-width:0;flex:1}.ht b{display:block;font-size:16px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:-.005em}.ht small{display:flex;align-items:center;gap:6px;font-size:13px;opacity:.85;white-space:nowrap;overflow:hidden;padding:2px 0 2px 2px}.ht small span:last-child{min-width:0;overflow:hidden;text-overflow:ellipsis}" +
			".dot{width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 2px rgba(255,255,255,.35);flex:none}.dot.off{background:#9ca3af}" +
			".head.faces .logo{display:none}.team{display:flex;flex:none;padding-left:10px}.team .av{width:34px;height:34px;margin-left:-10px;font-size:13px;background:color-mix(in srgb,var(--on-accent) 22%,var(--accent));color:var(--on-accent);box-shadow:0 0 0 2px var(--accent)}" +
			".hb{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;color:inherit;opacity:.9;flex:none}.hb:hover{background:rgba(255,255,255,.16);opacity:1}" +
			".menu{position:absolute;top:64px;" +
			(side === "right" ? "right" : "left") +
			":12px;background:var(--panel);color:var(--text);border-radius:12px;box-shadow:var(--shadow);padding:6px;min-width:220px;display:none;z-index:2}" +
			".menu.on{display:block}.menu button{display:flex;gap:10px;align-items:center;width:100%;padding:9px 10px;border-radius:8px;font-size:14px;text-align:left;line-height:1.3}.menu button:hover{background:var(--soft)}.menu .mi{display:grid;place-items:center;width:18px;height:18px;flex:none;color:var(--muted)}.menu .mi svg{display:block}" +
			// Body
			".body{flex:1;overflow-y:auto;padding:16px 14px 8px;display:flex;flex-direction:column;gap:2px;overscroll-behavior:contain;background:var(--bg);position:relative}" +
			".banner{position:sticky;top:-16px;margin:-16px -14px 8px;padding:6px 12px;font-size:12.5px;text-align:center;background:var(--soft);color:var(--muted);display:none;z-index:1}.banner.on{display:block}" +
			".day{align-self:center;font-size:12px;color:var(--muted);margin:14px 0 8px;font-weight:500}" +
			".sys{align-self:center;max-width:88%;font-size:13px;color:var(--muted);text-align:center;margin:10px 0;padding:8px 12px;border-radius:12px;background:var(--soft)}" +
			".grp{display:flex;gap:8px;align-items:flex-end;margin-top:10px;max-width:100%}" +
			".grp.me{flex-direction:row-reverse}" +
			".av{width:28px;height:28px;border-radius:50%;background:var(--soft2);color:var(--text);display:grid;place-items:center;font-size:12px;font-weight:700;flex:none;overflow:hidden}" +
			".av img{width:100%;height:100%;object-fit:cover}" +
			".col{display:flex;flex-direction:column;gap:3px;min-width:0;max-width:78%}.me .col{align-items:flex-end}" +
			".name{font-size:12px;color:var(--muted);margin:0 0 2px 4px;font-weight:500}" +
			".msg{padding:9px 13px;border-radius:18px;background:var(--soft);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;max-width:100%}.msg.new{animation:pop .22s cubic-bezier(.2,.8,.2,1)}" +
			".msg a{color:inherit;text-decoration:underline;text-underline-offset:2px}" +
			".msg code{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:.86em;padding:1px 5px;border-radius:5px;background:rgba(127,127,127,.16)}" +
			".me .msg code{background:rgba(0,0,0,.18)}" +
			".msg pre{margin:8px 0;padding:10px 12px;border-radius:10px;background:rgba(17,24,39,.06);overflow-x:auto;white-space:pre;word-break:normal;overflow-wrap:normal;font-size:12.5px;line-height:1.45;max-width:100%}" +
			".root.dark .msg pre{background:rgba(0,0,0,.35)}" +
			".me .msg pre{background:rgba(0,0,0,.2);color:inherit}" +
			".msg pre code{background:none;padding:0;font-size:inherit;border-radius:0}" +
			".msg .mh{font-weight:600;font-size:15px;line-height:1.35;margin:10px 0 4px}.msg .mh:first-child{margin-top:0}" +
			".me .msg{background:var(--accent);color:var(--on-accent)}" +
			".grp:not(.me) .msg:not(:last-of-type){border-bottom-left-radius:6px}.grp:not(.me) .msg+.msg,.grp:not(.me) .msg+.file,.grp:not(.me) .file+.msg{border-top-left-radius:6px}" +
			".me .msg:not(:last-of-type){border-bottom-right-radius:6px}.me .msg+.msg,.me .msg+.file,.me .file+.msg{border-top-right-radius:6px}" +
			".msg.pending{opacity:.6}.msg.failed{background:#fee2e2;color:#991b1b}" +
			".img{display:block;border-radius:14px;overflow:hidden;max-width:240px;background:var(--soft);line-height:0}.img img{max-width:240px;max-height:260px;width:auto;height:auto;display:block}" +
			".file{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:14px;background:var(--soft);color:var(--text);text-decoration:none;max-width:260px}.file:hover{background:var(--soft2)}" +
			".file .fi{width:34px;height:34px;border-radius:9px;background:var(--panel);display:grid;place-items:center;flex:none;color:var(--muted)}" +
			".file b{display:block;font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px}.file small{font-size:12px;color:var(--muted)}" +
			".meta{font-size:11.5px;color:var(--muted);margin:2px 6px 0;display:flex;gap:6px;align-items:center}" +
			".meta button{color:#dc2626;font-weight:600;display:inline-flex;gap:4px;align-items:center}" +
			".typing{display:flex;gap:4px;padding:13px 14px;border-radius:18px;background:var(--soft);width:max-content}" +
			".typing i{width:7px;height:7px;border-radius:50%;background:var(--muted);opacity:.5;animation:blink 1.2s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}" +
			"@keyframes blink{0%,60%,100%{opacity:.25;transform:translateY(0)}30%{opacity:.9;transform:translateY(-3px)}}" +
			"@keyframes pop{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}" +
			// Cards
			".card{margin:12px 2px 4px;padding:14px;border-radius:14px;background:var(--panel);box-shadow:0 0 0 1px var(--line),0 4px 14px -6px rgba(17,24,39,.12)}" +
			".card p{margin:0 0 10px;font-size:14px}.card .row{display:flex;gap:8px}.card .done{display:flex;gap:8px;align-items:center;font-size:13.5px;color:var(--muted)}.card .done b{color:var(--text);font-weight:600}" +
			".card .link{color:var(--accent);font-weight:600;font-size:13px}" +
			".in{flex:1;min-width:0;height:40px;padding:0 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);outline:none;font-size:14.5px}.in:focus-visible{outline:0}.in:focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent)}" +
			".btn{height:40px;padding:0 14px;border-radius:10px;background:var(--accent);color:var(--on-accent);font-weight:600;font-size:14px;flex:none}.btn:disabled{opacity:.5;cursor:default}" +
			".stack{display:flex;flex-direction:column;gap:8px}" +
			".err{color:#dc2626;font-size:12.5px;margin-top:6px;display:none}.err.on{display:block}" +
			// Composer
			".foot{flex:none;border-top:1px solid var(--line);background:var(--panel);padding:10px 10px max(10px,env(safe-area-inset-bottom))}" +
			".box{display:flex;align-items:flex-end;gap:6px;background:var(--bg);border:1px solid var(--line);border-radius:16px;padding:6px 6px 6px 12px;transition:border-color .15s,box-shadow .15s}" +
			".box:focus-within{border-color:color-mix(in srgb,var(--accent) 60%,transparent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 16%,transparent)}" +
			"textarea,textarea:focus-visible{flex:1;min-width:0;border:0;outline:0;background:transparent;resize:none;padding:7px 0;max-height:132px;font-size:15px;line-height:1.4}" +
			"textarea::placeholder,.in::placeholder{color:var(--muted)}" +
			".tool{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;color:var(--muted);flex:none}.tool:hover{background:var(--soft);color:var(--text)}" +
			".send{width:36px;height:36px;border-radius:11px;display:grid;place-items:center;background:var(--accent);color:var(--on-accent);flex:none;transition:opacity .15s,transform .15s}.send:disabled{opacity:.35;cursor:default}.send:not(:disabled):active{transform:scale(.94)}" +
			".note{font-size:11.5px;color:var(--muted);text-align:center;margin-top:8px}" +
			".note a{color:inherit}" +
			".drop{position:absolute;inset:8px;border-radius:14px;border:2px dashed var(--accent);background:color-mix(in srgb,var(--accent) 8%,var(--panel));display:none;place-items:center;font-weight:600;color:var(--accent);z-index:3}.drop.on{display:grid}" +
			".ts{margin:8px auto 0;display:none}.ts.on{display:block}" +
			".sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}" +
			// Topics
			".topics{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;margin:12px 0 4px}.topic{padding:8px 14px;border-radius:999px;box-shadow:inset 0 0 0 1.5px var(--accent);color:var(--accent);font-weight:600;font-size:14px;background:var(--panel);transition:background .15s}.topic:hover{background:color-mix(in srgb,var(--accent) 10%,var(--panel))}" +
			// A closed chat: the rating, and starting another
			".endt{display:flex;gap:8px;align-items:center;font-weight:600;font-size:14.5px;margin-bottom:10px}.endt span{width:26px;height:26px;border-radius:50%;background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent);display:grid;place-items:center;flex:none}" +
			".svs{display:flex;gap:4px;margin:2px 0 4px}.svs.nps{gap:3px}.sv{flex:1;min-width:0;height:38px;border-radius:9px;background:var(--soft);font-weight:600;font-size:14px;transition:background .15s}.sv:hover{background:var(--soft2)}.svs.choice{flex-direction:column}.svs.choice .sv{text-align:left;padding:0 12px;font-weight:500}.sve{display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);margin:0 2px 4px}" +
			".faces{display:flex;gap:6px;margin:2px 0 4px}.face{flex:1;height:44px;border-radius:12px;background:var(--soft);font-size:24px;line-height:1;display:grid;place-items:center;transition:transform .15s,background .15s}.face:hover{transform:scale(1.08);background:var(--soft2)}" +
			".card .hint{font-size:13px;color:var(--muted);margin:12px 0 8px}" +
			".btn.wide{width:100%;display:flex;gap:8px;align-items:center;justify-content:center}.btn.ghost{background:var(--soft);color:var(--text)}" +
			// Past conversations
			".hist{flex:1;display:none;flex-direction:column;min-height:0;background:var(--bg)}.histv .hist{display:flex}.histv .body,.histv .foot{display:none}" +
			".helpv{flex:1;display:none;flex-direction:column;min-height:0;background:var(--bg)}.helpm .helpv{display:flex}.helpm .body,.helpm .foot,.helpm .hist{display:none}" +
			".hsearch{padding:10px 12px;border-bottom:1px solid var(--line);background:var(--panel)}" +
			".hsearch input{width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--text);font:inherit;font-size:13px;outline:none}" +
			".hsearch input:focus{border-color:var(--accent)}" +
			".hbody{flex:1;overflow:auto;padding:12px 14px;font-size:13.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;color:var(--text)}" +
			".hcat{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin-bottom:4px}" +
			".htitle{font-size:16px;font-weight:600;margin:0 0 10px;color:var(--text)}" +
			".tabs{display:none;border-top:1px solid var(--line);background:var(--panel);flex-shrink:0}.hashelp .tabs{display:grid;grid-template-columns:1fr 1fr}" +
			".tab{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;padding:8px 4px;border:0;background:none;color:var(--muted);font:inherit;font-size:11px;font-weight:500;cursor:pointer;transition:color .12s}" +
			".tab:hover{color:var(--text)}.tab.on{color:var(--accent)}" +
			".hh{display:flex;align-items:center;gap:6px;padding:8px 12px;border-bottom:1px solid var(--line);font-size:15px;background:var(--panel)}.hh .hb{color:var(--text)}.hh .hb:hover{background:var(--soft)}" +
			".hl{flex:1;overflow-y:auto;padding:8px;display:flex;flex-direction:column;gap:2px;overscroll-behavior:contain}" +
			".hi{display:flex;gap:12px;align-items:center;width:100%;padding:10px;border-radius:12px;text-align:left}.hi:hover,.hi.cur{background:var(--soft)}.hi .av{width:36px;height:36px}" +
			".hx{min-width:0;flex:1}.hx b{display:block;font-weight:600;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.hx small{font-size:12.5px;color:var(--muted)}" +
			".hempty{padding:28px 16px;text-align:center;color:var(--muted);font-size:14px}" +
			".hf{padding:12px;border-top:1px solid var(--line);background:var(--panel)}" +
			// The newsletter card
			".nl{position:relative}.nl .nh{display:flex;gap:10px;align-items:center;margin-bottom:6px;padding-right:22px}.nl .nh span{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;flex:none;background:color-mix(in srgb,var(--accent) 14%,var(--panel));color:var(--accent)}.nl .nh b{font-size:14.5px}" +
			".nl .nd{font-size:13.5px;color:var(--muted);margin:0 0 10px}.nl .latest{display:block;padding:10px 12px;border-radius:10px;background:var(--soft);color:var(--text);text-decoration:none;margin-bottom:10px}.nl .latest:hover{background:var(--soft2)}.nl .latest small{display:block;font-size:11.5px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}.nl .latest b{font-size:14px;font-weight:600}" +
			".nl .state{font-size:13.5px;color:var(--muted);margin:0 0 8px}.nl .state b{color:var(--text)}.nl .more{display:flex;gap:12px;margin-top:10px}.nl .x{position:absolute;top:8px;right:8px;width:24px;height:24px;border-radius:6px;display:grid;place-items:center;color:var(--muted)}.nl .x:hover{background:var(--soft)}" +
			// The help center's suggestions
			".sug .sl{display:flex;flex-direction:column;gap:6px;margin-bottom:10px}.sug .sl a{display:block;padding:10px 12px;border-radius:10px;background:var(--soft);color:var(--text);text-decoration:none}.sug .sl a:hover{background:var(--soft2)}.sug .sl b{display:block;font-size:14px;font-weight:600}.sug .sl span{display:block;font-size:12.5px;color:var(--muted);margin-top:2px}" +
			// A banner across the top of the page, or a pop-up in the middle
			".bar{position:fixed;top:0;left:0;right:0;z-index:2147483000;background:var(--accent);color:var(--on-accent);padding:10px 48px 10px 16px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:center;font-size:14.5px;box-shadow:0 2px 12px rgba(0,0,0,.15);animation:pop .25s ease}" +
			".bar .pt{font-weight:700}.bar .pa{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.bar .btn{height:34px;background:var(--on-accent);color:var(--accent)}.bar .in{height:34px;max-width:220px;background:#fff;color:#111;border:0}.bar .px a{color:inherit}.bar .x{position:absolute;top:50%;right:10px;transform:translateY(-50%);width:28px;height:28px;border-radius:8px;display:grid;place-items:center;color:inherit}.bar .x:hover{background:rgba(255,255,255,.18)}.bar .err{color:inherit;font-weight:600}.bar .ok{font-weight:600}" +
			".modal{position:fixed;inset:0;z-index:2147483000;background:rgba(17,24,39,.45);display:grid;place-items:center;padding:16px;animation:pop .2s ease}.modal .pbox{position:relative;width:100%;max-width:420px;background:var(--panel);color:var(--text);border-radius:18px;padding:24px;box-shadow:0 24px 60px -12px rgba(0,0,0,.35)}" +
			".modal .pt{display:block;font-size:19px;font-weight:700;margin:0 24px 8px 0}.modal .px{display:block;font-size:15px;color:var(--muted);margin-bottom:16px}.modal .pa{display:flex;flex-direction:column;gap:8px}.modal .pa .row{display:flex;gap:8px}.modal .btn{width:100%}.modal .row .btn{width:auto}.modal .ok{font-weight:600;color:var(--accent)}.modal .x{position:absolute;top:12px;right:12px;width:30px;height:30px;border-radius:8px;display:grid;place-items:center;color:var(--muted)}.modal .x:hover{background:var(--soft)}a.btn{display:inline-flex;align-items:center;justify-content:center;text-decoration:none}" +
			extras(cfg) +
			// The brand's own CSS goes last (it only reaches inside the widget).
			(cfg.custom_css ? String(cfg.custom_css) : "")
		);
	}

	var FONTS = {
		system: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif",
		rounded:
			"ui-rounded,'SF Pro Rounded','Nunito','Varela Round','Quicksand',-apple-system,'Segoe UI',sans-serif",
		serif: "ui-serif,Georgia,'Iowan Old Style','Palatino Linotype',Cambria,serif",
		mono: "ui-monospace,'SF Mono',Menlo,Consolas,'Liberation Mono',monospace",
	};
	/** The site's own font (the widget's styles don't inherit it). */
	function siteFont() {
		try {
			return (
				getComputedStyle(document.body || document.documentElement).fontFamily ||
				FONTS.system
			);
		} catch (_) {
			return FONTS.system;
		}
	}
	/** Hex to "r,g,b" for rgba(). */
	function rgb(hex) {
		var n = parseInt(String(hex || "#2563eb").slice(1), 16);
		return ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255);
	}

	/** The look's choices over the base styles: corners, header, background, type, sizes. */
	function extras(cfg) {
		var out = "";
		// Corners: the panel's radius; bubbles, fields and buttons follow it.
		var R = {
			square: [4, 6, 4, 8],
			soft: [12, 12, 8, 14],
			rounded: [18, 18, 10, 28],
			pill: [26, 22, 20, 999],
		}[cfg.corners || "rounded"] || [18, 18, 10, 28];
		out +=
			"@media (min-width:481px){.panel{border-radius:" +
			R[0] +
			"px}}" +
			".msg,.typing{border-radius:" +
			R[1] +
			"px}" +
			".grp:not(.me) .msg:not(:last-of-type){border-bottom-left-radius:" +
			Math.min(6, R[1]) +
			"px}" +
			".me .msg:not(:last-of-type){border-bottom-right-radius:" +
			Math.min(6, R[1]) +
			"px}" +
			".in,.btn,.hb,.tool,.send,.logo{border-radius:" +
			R[2] +
			"px}" +
			".box{border-radius:" +
			Math.min(R[2] + 6, 28) +
			"px}" +
			".card,.file,.img,.nudge,.menu,.sys{border-radius:" +
			Math.min(R[1], 16) +
			"px}" +
			".launcher{border-radius:" +
			R[3] +
			"px}";
		// Sizes.
		var L = { small: 48, medium: 56, large: 64 }[cfg.launcher_size || "medium"] || 56;
		out +=
			".launcher{height:" +
			L +
			"px;min-width:" +
			L +
			"px}" +
			".open .launcher.label{width:" +
			L +
			"px}" +
			"@media (min-width:481px){.panel{bottom:calc(" +
			(cfg.offset_y == null ? 20 : cfg.offset_y) +
			"px + " +
			(L + 16) +
			"px)}}" +
			".nudge{bottom:calc(" +
			(cfg.offset_y == null ? 20 : cfg.offset_y) +
			"px + " +
			(L + 12) +
			"px)}";
		var W = { compact: [340, 560], regular: [380, 640], wide: [440, 720] }[
			cfg.width || "regular"
		] || [380, 640];
		out +=
			"@media (min-width:481px){.panel{width:" +
			W[0] +
			"px;height:min(" +
			W[1] +
			"px,calc(100vh - " +
			((cfg.offset_y == null ? 20 : cfg.offset_y) + L + 40) +
			"px))}}";
		var T = { small: 14, medium: 15, large: 16.5 }[cfg.text_size || "medium"] || 15;
		out +=
			".root{font-size:" +
			T +
			"px}textarea{font-size:" +
			Math.max(T, 16) +
			"px}@media (min-width:481px){textarea{font-size:" +
			T +
			"px}}";
		// Type.
		var font = cfg.font === "site" ? siteFont() : FONTS[cfg.font] || FONTS.system;
		out += ".root{font-family:" + font + "}";
		// Header.
		if (cfg.header === "gradient")
			out +=
				".head{background:linear-gradient(135deg," +
				cfg.color +
				" 0%," +
				(cfg.color2 || cfg.color) +
				" 100%)}" +
				(cfg.color2
					? ""
					: ".head{background:linear-gradient(135deg," +
						cfg.color +
						",color-mix(in srgb," +
						cfg.color +
						" 55%,#000))}");
		else if (cfg.header === "plain")
			out +=
				".head{background:var(--panel);color:var(--text);border-bottom:1px solid var(--line)}" +
				".head .logo{background:var(--accent);color:var(--on-accent)}" +
				".head .hb:hover{background:var(--soft)}.head .dot{box-shadow:0 0 0 2px var(--panel)}" +
				".head .team .av{background:var(--soft2);color:var(--text);box-shadow:0 0 0 2px var(--panel)}";
		// The conversation's background.
		var tint = "rgba(" + rgb(cfg.color) + ",";
		if (cfg.background === "tint")
			out +=
				".body{background:linear-gradient(180deg," +
				tint +
				".08)," +
				tint +
				".02) 60%),var(--bg)}";
		else if (cfg.background === "dots")
			out +=
				".body{background-color:var(--bg);background-image:radial-gradient(" +
				tint +
				".22) 1px,transparent 1.2px);background-size:16px 16px}";
		else if (cfg.background === "grid")
			out +=
				".body{background-color:var(--bg);background-image:linear-gradient(" +
				tint +
				".08) 1px,transparent 1px),linear-gradient(90deg," +
				tint +
				".08) 1px,transparent 1px);background-size:22px 22px}";
		else if (cfg.background === "gradient")
			out +=
				".body{background:radial-gradient(120% 60% at 50% 0%," +
				tint +
				".16),transparent 70%),var(--bg)}";
		// The visitor's bubbles.
		if (cfg.bubbles === "soft")
			out +=
				".me .msg{background:color-mix(in srgb,var(--accent) 16%,var(--panel));color:var(--text)}";
		else if (cfg.bubbles === "outline")
			out +=
				".me .msg{background:transparent;color:var(--text);box-shadow:inset 0 0 0 1.5px var(--accent)}";
		// The team's bubbles.
		if (cfg.team_bubbles === "outline")
			out +=
				".grp:not(.me) .msg,.typing{background:var(--panel);box-shadow:inset 0 0 0 1px var(--line)}";
		else if (cfg.team_bubbles === "accent")
			out +=
				".grp:not(.me) .msg{background:color-mix(in srgb,var(--accent) 10%,var(--panel))}";
		// Depth.
		if (cfg.shadow === "none")
			out += ".panel,.nudge{box-shadow:0 0 0 1px var(--line)}.launcher{box-shadow:none}";
		else if (cfg.shadow === "strong")
			out +=
				".panel{box-shadow:0 40px 90px -16px rgba(0,0,0,.45),0 8px 24px rgba(0,0,0,.18)}";
		// Showing it.
		// No launcher under the panel: it sits on the corner. "auto": none until the visitor has
		// opened the chat once (from the page's own button), then the bubble, to come back to it.
		var flush =
			".panel{bottom:" +
			(Number(cfg.offset_y) || 0) +
			"px;height:min(640px,calc(100vh - " +
			((Number(cfg.offset_y) || 0) + 24) +
			"px))}";
		if (cfg.launcher === "hidden") out += ".launcher{display:none!important}" + flush;
		if (cfg.launcher === "auto")
			out +=
				".root:not(.ever) .launcher{display:none!important}.root:not(.ever) .panel{bottom:" +
				(Number(cfg.offset_y) || 0) +
				"px}" +
				// The × on the bubble's top corner: shown on hover or focus (always on touch screens).
				".hide{position:fixed;z-index:2147483001;" +
				(cfg.position === "left" ? "left" : "right") +
				":" +
				((cfg.offset_x == null ? 20 : Number(cfg.offset_x)) + L - 18) +
				"px;bottom:" +
				((cfg.offset_y == null ? 20 : Number(cfg.offset_y)) + L - 18) +
				"px;width:22px;height:22px;border-radius:50%;display:grid;place-items:center;background:var(--panel);color:var(--muted);border:1px solid var(--line);box-shadow:0 2px 8px rgba(17,24,39,.18);opacity:0;transform:scale(.8);transition:opacity .15s,transform .15s}" +
				".launcher:hover~.hide,.hide:hover,.hide:focus-visible{opacity:1;transform:none}.hide:hover{color:var(--text)}" +
				"@media (hover:none){.hide{opacity:1;transform:none}}" +
				".root:not(.ever) .hide,.open .hide{display:none}";
		if (cfg.hide_mobile)
			out += "@media (max-width:480px){.launcher,.nudge{display:none!important}}";
		if (cfg.z_index) out += ".launcher,.panel,.nudge{z-index:" + (cfg.z_index | 0) + "}";
		return out;
	}

	// ── The widget ─────────────────────────────────────────────────────────────

	var cfg = c;
	var state = {
		open: false,
		messages: [],
		conversation: null,
		typing: null,
		unread: 0,
		sending: false,
		online: true,
		ws: null,
		wsTries: 0,
		poll: null,
		awayShown: false,
	};
	var stored = load();
	/** The website's signed identity token (identity verification), when it gave one. */
	var preset = window.MailroomChatSettings || {};
	var identity = typeof preset.identity === "string" ? preset.identity : null;
	var verified = () =>
		!!identity ||
		!!(state.conversation && state.conversation.visitor && state.conversation.visitor.verified);
	var opener = null;
	/** The page's own theme (MailroomChatSettings.theme / MailroomChat.setTheme) wins over the
	 * widget's "auto", which follows the device. */
	var pageTheme = preset.theme === "dark" || preset.theme === "light" ? preset.theme : null;
	function isDark() {
		if (pageTheme) return pageTheme === "dark";
		return (
			cfg.theme === "dark" ||
			(cfg.theme !== "light" &&
				!!window.matchMedia &&
				matchMedia("(prefers-color-scheme: dark)").matches)
		);
	}
	function rootClass() {
		return (
			"root" +
			(dark ? " dark" : "") +
			(state.open ? " open" : "") +
			((stored.ever || stored.token) && !stored.hidden ? " ever" : "")
		);
	}
	var dark = isDark();

	var host = h("div", { id: "mailroom-chat-" + KEY, "data-mailroom-chat": "" });
	host.style.cssText = "position:fixed;z-index:2147483000;inset:auto";
	// What the visitor types is theirs: the page's own keyboard shortcuts (a «/» that opens its
	// search, an «n» for new…) never see it. From the page, the shadow root's field reads as this
	// host, so the page can't tell on its own.
	["keydown", "keypress", "keyup"].forEach((t) => {
		host.addEventListener(t, (e) => e.stopPropagation());
	});
	var shadow = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
	var style = h("style", { text: css(cfg) });
	var root = h("div", { class: rootClass() });
	shadow.appendChild(style);
	shadow.appendChild(root);

	// Launcher
	/** The launcher's icon (the brand's logo, or one of a few), and the arrow it turns into. */
	function launcherIcon() {
		var mark = cfg.brand_logo || cfg.logo;
		var a =
			cfg.launcher_icon === "logo" && mark
				? '<img src="' +
					String(mark).replace(/"/g, "&quot;") +
					'" alt="" style="width:30px;height:30px;border-radius:50%;object-fit:cover">'
				: svg(ICON[cfg.launcher_icon] || ICON.chat, 24);
		return '<span class="a">' + a + '</span><span class="b">' + svg(ICON.down, 26) + "</span>";
	}
	var badge = h("span", { class: "badge", "aria-hidden": "true" });
	var launcher = h(
		"button",
		{
			class: "launcher" + (cfg.launcher === "label" ? " label" : ""),
			type: "button",
			"aria-label": T("Open chat"),
			"aria-expanded": "false",
			onclick: () => {
				toggle();
			},
		},
		[
			h("span", { class: "ic", html: launcherIcon() }),
			cfg.launcher === "label"
				? h("span", { class: "lt", text: cfg.launcher_text || "Chat" })
				: null,
			badge,
		],
	);

	// Nudge
	var nudgeWho = h("div", { class: "who" });
	var nudgeWhat = h("div", { class: "what" });
	var nudgeAv = h("div", { class: "av" });
	var nudge = h("div", { class: "nudge", role: "status" }, [
		nudgeAv,
		h(
			"button",
			{
				type: "button",
				style: "text-align:left;flex:1;min-width:0",
				onclick: () => {
					openPanel();
				},
			},
			[nudgeWho, nudgeWhat],
		),
		h("button", {
			class: "x",
			type: "button",
			"aria-label": T("Dismiss"),
			html: svg(ICON.close, 14),
			onclick: () => {
				nudge.classList.remove("on");
			},
		}),
	]);

	// Panel
	function logoEl(cls) {
		var el = h("div", { class: cls });
		if (cfg.logo) el.appendChild(h("img", { src: cfg.logo, alt: "" }));
		else el.textContent = initial(cfg.title);
		return el;
	}
	var statusDot = h("span", { class: "dot", "aria-hidden": "true" });
	var statusText = h("span");
	var statusLine = h("small", null, [statusDot, statusText]);
	// Who answers here: up to three faces in the header.
	var teamEl = h("div", { class: "team", "aria-hidden": "true" });
	var menu = h("div", { class: "menu", role: "menu" });
	var menuBtn = h("button", {
		class: "hb",
		type: "button",
		"aria-label": T("More options"),
		"aria-haspopup": "menu",
		html: svg(ICON.more),
		onclick: (e) => {
			e.stopPropagation();
			buildMenu();
			menu.classList.toggle("on");
		},
	});
	var head = h("div", { class: "head" }, [
		logoEl("logo"),
		teamEl,
		h("div", { class: "ht" }, [h("b", { text: cfg.title }), statusLine]),
		menuBtn,
		h("button", {
			class: "hb",
			type: "button",
			"aria-label": T("Minimize chat"),
			title: T("Minimize chat"),
			html: svg(ICON.down, 22),
			onclick: () => {
				closePanel();
			},
		}),
	]);
	var banner = h("div", { class: "banner", role: "status" });
	var list = h("div", { role: "log", "aria-live": "polite", "aria-relevant": "additions" });
	list.style.cssText = "display:flex;flex-direction:column;gap:2px";
	var typingRow = h("div");
	var cards = h("div");
	var tsBox = h("div", { class: "ts" });
	var body = h("div", { class: "body" }, [banner, list, typingRow, cards, tsBox]);
	var drop = h("div", { class: "drop", text: T("Drop to send") });
	var input = h("textarea", {
		rows: "1",
		placeholder: cfg.placeholder || T("Write a message…"),
		"aria-label": T("Message"),
		maxlength: "4000",
	});
	var fileInput = h("input", {
		type: "file",
		accept: (cfg.files && cfg.files.accept) || "",
		style: "display:none",
	});
	var sendBtn = h("button", {
		class: "send",
		type: "submit",
		"aria-label": "Send",
		html: svg(ICON.send, 18),
		disabled: true,
	});
	// Shown when the chat takes files (setComposer); the settings page can turn them on and off.
	var attachBtn = h("button", {
		class: "tool",
		type: "button",
		"aria-label": T("Attach a file"),
		html: svg(ICON.clip),
		onclick: () => {
			fileInput.click();
		},
	});
	var form = h("form", { class: "box" }, [input, attachBtn, sendBtn]);
	var note = h("div", { class: "note" });
	var foot = h("div", { class: "foot" }, [form, note, fileInput]);
	// The visitor's other conversations (the ⋯ menu), in place of this one.
	var historyEl = h("div", { class: "hist" });
	var helpEl = h("div", { class: "helpv" });
	var tabMsg = h(
		"button",
		{
			type: "button",
			class: "tab on",
			onclick: () => {
				showMessagesTab();
			},
		},
		[h("span", { html: svg(ICON.chat, 18) }), h("span", { text: T("Messages") })],
	);
	var tabHelp = h(
		"button",
		{
			type: "button",
			class: "tab",
			style: cfg.help ? "" : "display:none",
			onclick: () => {
				showHelpTab();
			},
		},
		[h("span", { html: svg(ICON.help, 18) }), h("span", { text: T("Help") })],
	);
	var newsDot = h("span", {
		style: "display:none;width:6px;height:6px;border-radius:99px;background:#ef4444;margin-left:3px",
	});
	var tabNews = h(
		"button",
		{
			type: "button",
			class: "tab",
			style: "display:none",
			onclick: () => {
				showNewsTab();
			},
		},
		[
			h("span", { html: svg(ICON.sparkle || ICON.help, 18) }),
			h("span", {}, [T("News"), newsDot]),
		],
	);
	var tabsBar = h("nav", { class: "tabs", "aria-label": "Messenger" }, [
		tabMsg,
		tabHelp,
		tabNews,
	]);
	var panel = h(
		"div",
		{
			class: "panel",
			role: "dialog",
			"aria-label": cfg.title + " chat",
			"aria-modal": "false",
		},
		[head, menu, body, historyEl, helpEl, foot, tabsBar, drop],
	);
	if (cfg.help) panel.classList.add("hashelp");
	root.appendChild(nudge);
	root.appendChild(panel);
	root.appendChild(launcher);
	// "auto": the page has its own button, so the bubble is only a way back. The visitor can put it
	// away (it comes back when they open the chat again or the team writes).
	var hideBtn =
		cfg.launcher === "auto"
			? h("button", {
					class: "hide",
					type: "button",
					"aria-label": T("Hide chat"),
					title: T("Hide chat"),
					html: svg(ICON.close, 12),
					onclick: (e) => {
						e.stopPropagation();
						hideBubble();
					},
				})
			: null;
	if (hideBtn) root.appendChild(hideBtn);

	if (cfg.retention)
		note.textContent = T("Chats are deleted {x} after the last message.").replace(
			"{x}",
			retentionText(cfg.retention),
		);
	// ── The header: who answers, how soon, and whether you're open ─────────────

	var REPLY = {
		minutes: "Replies in a few minutes",
		hour: "Replies in under an hour",
		hours: "Replies in a few hours",
		day: "Replies within a day",
	};
	/** The wall clock in a time zone: weekday (0 Sunday) and minutes since midnight. */
	function zoneParts(at, tz) {
		var parts;
		try {
			parts = new Intl.DateTimeFormat("en-US", {
				timeZone: tz,
				weekday: "short",
				hour: "2-digit",
				minute: "2-digit",
				hourCycle: "h23",
			}).formatToParts(new Date(at));
		} catch (_) {
			return null;
		}
		var get = (t) => {
			for (var i = 0; i < parts.length; i++) if (parts[i].type === t) return parts[i].value;
			return "";
		};
		return {
			day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")),
			minutes: Number(get("hour")) * 60 + Number(get("minute")),
		};
	}
	/** The inbox's business hours now: { open: true }, or when it opens next; null without them. */
	function hoursNow() {
		var hr = cfg.show_hours && cfg.hours;
		if (!hr || !hr.days || !hr.days.length) return null;
		var mins = (s) => Number(String(s).slice(0, 2)) * 60 + Number(String(s).slice(3, 5));
		var open = mins(hr.start);
		var close = mins(hr.end);
		var t = Date.now();
		t -= t % 60000;
		for (var i = 0; i < 16; i++) {
			var l = zoneParts(t, hr.timezone);
			if (!l) return null;
			var workday = hr.days.indexOf(l.day) >= 0;
			if (workday && l.minutes >= open && l.minutes < close)
				return i === 0 ? { open: true } : { open: false, at: t };
			if (!workday || l.minutes >= close) t += (1440 - l.minutes + open) * 60000;
			else t += (open - l.minutes) * 60000;
		}
		return null;
	}
	/** "Back today at 9:00 AM", in the visitor's own time. */
	function backText(at) {
		var d = new Date(at);
		var now = new Date();
		var tomorrow = new Date();
		tomorrow.setDate(now.getDate() + 1);
		var t = fmtTime(at);
		if (d.toDateString() === now.toDateString())
			return T("Back today at {t}").replace("{t}", t);
		if (d.toDateString() === tomorrow.toDateString())
			return T("Back tomorrow at {t}").replace("{t}", t);
		var day = d.toLocaleDateString(LANG === "es" ? "es-MX" : [], { weekday: "long" });
		return T("Back {day} at {t}").replace("{day}", day).replace("{t}", t);
	}
	function renderStatus() {
		var hs = hoursNow();
		var away = !!(hs && !hs.open && hs.at);
		var text = away
			? backText(hs.at)
			: cfg.reply_time === "auto" && (cfg.usual_reply || cfg.preview)
				? T(REPLY[cfg.usual_reply] || REPLY.minutes)
				: cfg.subtitle || "";
		statusText.textContent = text;
		statusDot.classList.toggle("off", away);
		statusLine.style.display = text ? "" : "none";
	}
	function renderTeam() {
		teamEl.textContent = "";
		var people = cfg.team || [];
		// The preview shows how it looks before anyone has answered a chat.
		if (cfg.preview && !people.length)
			people = [{ name: "Alex" }, { name: "Sam" }, { name: "Jo" }];
		if (!cfg.show_team) people = [];
		for (var i = 0; i < people.length && i < 3; i++)
			teamEl.appendChild(faceEl(people[i].name, people[i].avatar));
		teamEl.style.display = people.length ? "" : "none";
		// The faces stand where the logo was.
		head.classList.toggle("faces", people.length > 0);
	}

	function retentionText(days) {
		if (days % 365 === 0) return days / 365 === 1 ? T("a year") : days / 365 + T(" years");
		if (days % 30 === 0) return days / 30 === 1 ? T("a month") : days / 30 + T(" months");
		return days + T(" days");
	}

	// ── Rendering ──────────────────────────────────────────────────────────────

	var FIVE_MIN = 5 * 60 * 1000;

	function greetingMessage() {
		// Opened from a pop-up message: it's what greets them.
		var text = state.popup ? state.popup.text : cfg.greeting;
		return text
			? {
					id: "greeting",
					author: "team",
					name: null,
					text: text,
					files: [],
					at: null,
					greeting: true,
				}
			: null;
	}

	// Lines already on screen: a redraw (new settings, a refresh) keeps them still, and only a
	// line that's new pops in.
	var seen = {};
	function fresh(m) {
		var k = m.client_id || m.id || m.text;
		if (seen[k]) return false;
		seen[k] = true;
		return true;
	}

	/** Who wrote a team line: their photo, their initial, or the brand's logo. */
	function faceEl(name, avatar) {
		if (avatar) return h("div", { class: "av" }, [h("img", { src: avatar, alt: "" })]);
		return name ? h("div", { class: "av", text: initial(name) }) : logoEl("av");
	}

	/** The visitor's last line, once someone on the team read it (before any answer). */
	var seenId = null;
	function seenLine() {
		var at = state.conversation && state.conversation.team_seen_at;
		for (var i = state.messages.length - 1; i >= 0; i--) {
			var m = state.messages[i];
			if (m.author === "system" || m.local) continue;
			if (m.author !== "visitor") return null;
			if (m.pending || m.failed) return null;
			return at && m.at && at >= m.at ? m.id : null;
		}
		return null;
	}

	function render() {
		list.textContent = "";
		seenId = seenLine();
		var msgs = state.messages.slice();
		var g = greetingMessage();
		if (g) msgs.unshift(g);
		var lastDay = null;
		var grp = null;
		var prev = null;
		for (var i = 0; i < msgs.length; i++) {
			var m = msgs[i];
			if (m.author === "system") {
				list.appendChild(h("div", { class: "sys", text: m.text }));
				grp = null;
				prev = null;
				continue;
			}
			if (m.at) {
				var day = new Date(m.at).toDateString();
				if (
					day !== lastDay &&
					(lastDay !== null || i > (g ? 1 : 0) || state.messages.length > 0)
				) {
					if (lastDay !== day)
						list.appendChild(h("div", { class: "day", text: fmtDay(m.at) }));
					grp = null;
				}
				lastDay = day;
			}
			var mine = m.author === "visitor";
			var same =
				grp &&
				prev &&
				prev.author === m.author &&
				(prev.name || "") === (m.name || "") &&
				(!m.at || !prev.at || new Date(m.at) - new Date(prev.at) < FIVE_MIN);
			if (!same) {
				var col = h("div", { class: "col" });
				var av = null;
				if (!mine) {
					av = faceEl(m.name, m.avatar);
					col.appendChild(h("div", { class: "name", text: m.name || cfg.title }));
				}
				grp = h("div", { class: "grp" + (mine ? " me" : "") }, [av, col]);
				grp._col = col;
				list.appendChild(grp);
			}
			var colEl = grp._col;
			var old = colEl.querySelector(".meta");
			if (old) old.remove();
			if (m.text) {
				var b = h("div", {
					class:
						"msg" +
						(fresh(m) ? " new" : "") +
						(m.pending ? " pending" : "") +
						(m.failed ? " failed" : ""),
				});
				b.appendChild(linkify(m.text));
				colEl.appendChild(b);
			}
			for (var j = 0; j < (m.files || []).length; j++)
				colEl.appendChild(fileEl(m.files[j], m));
			var meta = metaFor(m);
			if (meta) colEl.appendChild(meta);
			prev = m;
		}
		renderTyping();
		renderCards();
		syncMenu();
		scrollDown();
	}

	function fileEl(f, m) {
		if (f.image && f.url)
			return h(
				"a",
				{ class: "img", href: f.url, target: "_blank", rel: "noopener noreferrer" },
				[h("img", { src: f.url, alt: f.filename, loading: "lazy", onload: scrollDown })],
			);
		return h(
			f.url ? "a" : "div",
			{
				class: "file" + (m.pending ? " pending" : ""),
				href: f.url || null,
				target: f.url ? "_blank" : null,
				rel: "noopener noreferrer",
			},
			[
				h("span", { class: "fi", html: svg(ICON.file, 18) }),
				h("span", { style: "min-width:0" }, [
					h("b", { text: f.filename }),
					h("small", { text: m.pending ? T("Uploading…") : fmtSize(f.size || 0) }),
				]),
			],
		);
	}

	function metaFor(m) {
		if (m.greeting) return null;
		if (m.failed)
			return h("div", { class: "meta" }, [
				h("span", { text: m.error || T("Not sent") }),
				h("button", {
					type: "button",
					html: svg(ICON.retry, 12) + T("Retry"),
					onclick: () => {
						retry(m);
					},
				}),
			]);
		if (m.pending) return h("div", { class: "meta", text: T("Sending…") });
		if (!m.at) return null;
		return h("div", {
			class: "meta",
			text: fmtTime(m.at) + (m.id === seenId ? " · " + T("Seen") : ""),
		});
	}

	function renderTyping() {
		typingRow.textContent = "";
		if (!state.typing) return;
		var who = state.typing.name;
		typingRow.appendChild(
			h("div", { class: "grp" }, [
				faceEl(who, state.typing.avatar),
				h("div", { class: "col" }, [
					h("span", { class: "sr", text: (who || cfg.title) + " is typing" }),
					h("div", { class: "typing", "aria-hidden": "true" }, [h("i"), h("i"), h("i")]),
				]),
			]),
		);
	}

	var needEmail = () =>
		cfg.ask_email === "required" && !state.conversation && !stored.email && !verified();

	var ended = () => !!state.conversation && state.conversation.status === "resolved";

	function renderCards() {
		cards.textContent = "";
		if (ended()) {
			cards.appendChild(endedCard());
			return;
		}
		if (!cfg.preview && needEmail()) {
			cards.appendChild(emailCard(true));
			return;
		}
		if (showTopics()) cards.appendChild(topicsEl());
		if (showNewsletter()) cards.appendChild(newsletterCard());
		if (suggested && !answered()) cards.appendChild(suggestCard());
		// An agent answers: the visitor can ask for a person at any time.
		if (state.conversation && state.conversation.with_agent)
			cards.appendChild(
				h("div", { class: "topics" }, [
					h("button", {
						type: "button",
						class: "topic",
						text: T("Talk to a person"),
						onclick: () => {
							askPerson();
						},
					}),
				]),
			);
		if (cfg.preview || verified()) return;
		var visitorWrote = state.messages.some((m) => m.author === "visitor" && !m.failed);
		if (cfg.ask_email !== "off" && visitorWrote && state.conversation) {
			var email = state.conversation.visitor && state.conversation.visitor.email;
			if (!email && !stored.emailDismissed) cards.appendChild(emailCard(false));
			else if (email && stored.emailJustSaved) cards.appendChild(savedCard(email));
		}
	}

	function emailCard(before) {
		var name = cfg.ask_name
			? h("input", {
					class: "in",
					type: "text",
					placeholder: T("Your name"),
					autocomplete: "name",
					"aria-label": T("Your name"),
				})
			: null;
		var email = h("input", {
			class: "in",
			type: "email",
			placeholder: T("you@example.com"),
			autocomplete: "email",
			required: true,
			"aria-label": T("Your email"),
		});
		var err = h("div", { class: "err" });
		var btn = h("button", {
			class: "btn",
			type: "submit",
			text: before ? T("Start") : T("Save"),
		});
		var f = h("form", { class: "card" }, [
			h("p", {
				text: before
					? T("Leave your email so we can reply even if you leave this page.")
					: T("Get our reply by email too, in case you leave:"),
			}),
			h("div", { class: "stack" }, [name, h("div", { class: "row" }, [email, btn])]),
			err,
			!before
				? h("button", {
						type: "button",
						class: "link",
						style: "margin-top:8px",
						text: T("No thanks"),
						onclick: () => {
							stored = save({ emailDismissed: true });
							renderCards();
						},
					})
				: null,
		]);
		f.addEventListener("submit", (e) => {
			e.preventDefault();
			var v = email.value.trim();
			if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
				err.textContent = T("That doesn't look like an email address.");
				err.classList.add("on");
				return;
			}
			var nm = name ? name.value.trim() : null;
			if (before) {
				stored = save({ email: v, name: nm || stored.name || null });
				renderCards();
				setComposer();
				input.focus();
				return;
			}
			btn.disabled = true;
			api("POST", "/profile", { email: v, name: nm || undefined })
				.then((r) => {
					state.conversation = r.conversation;
					stored = save({ email: v, emailJustSaved: true });
					renderCards();
				})
				.catch((e2) => {
					btn.disabled = false;
					err.textContent = e2.message;
					err.classList.add("on");
				});
		});
		return f;
	}

	function savedCard(email) {
		return h("div", { class: "card" }, [
			h("div", { class: "done" }, [
				h("span", { html: svg(ICON.mail, 18) }),
				h("span", null, [
					T("We'll email you at "),
					h("b", { text: email }),
					T(" if you leave."),
				]),
			]),
		]);
	}

	// Topics: buttons under the greeting that start the chat with their words (the team's
	// settings tag it and give it to someone).
	function topicList() {
		return (cfg.topics || []).filter((t) => t && String(t.label || "").trim());
	}
	function showTopics() {
		if (!topicList().length || state.sending) return false;
		if (cfg.preview) return !state.previewUsed;
		return !state.conversation && !state.messages.some((m) => m.author === "visitor");
	}
	function topicsEl() {
		return h(
			"div",
			{ class: "topics" },
			(cfg.topics || []).map((t, i) =>
				t && String(t.label || "").trim()
					? h("button", {
							type: "button",
							class: "topic",
							text: t.label,
							onclick: () => {
								send(t.label, i);
							},
						})
					: null,
			),
		);
	}

	// ── The chat's newsletter ──────────────────────────────────────────────────
	// Its latest issue and a sign-up. A visitor the website signed in sees whether they get it and
	// changes it here; anyone else is sent a confirmation email (the newsletter's sign-up form).

	/** What the server says about the signed-in visitor: { known, popups, newsletter }. */
	var audience = null;
	/** Opened from the ⋯ menu. */
	var nlOpen = false;
	var nlNote = null;
	function hasTargeted() {
		return (cfg.popups || []).some((p) => p && p.targeted);
	}
	function loadAudience() {
		audience = null;
		if (!identity || cfg.preview || !(cfg.newsletter || hasTargeted())) return;
		var mine = identity;
		api("POST", "/audience", { identity: mine })
			.then((r) => {
				if (mine !== identity) return;
				audience = r;
				popupPath = null;
				checkPopups();
				renderCards();
			})
			.catch(() => {});
	}
	function nlKnown() {
		return audience && audience.newsletter ? audience.newsletter : null;
	}
	function showNewsletter() {
		if (!cfg.newsletter || state.sending) return false;
		if (nlOpen) return true;
		if (stored.nlDismissed || ended()) return false;
		if (cfg.preview) return !state.previewUsed;
		return !state.conversation && !state.messages.some((m) => m.author === "visitor");
	}
	/** Subscribe (or not), from the card or a banner. Resolves with the words to show. */
	function subscribeNl(action, email) {
		var known = nlKnown();
		if (known)
			return api("POST", "/subscribe", { identity: identity, action: action }).then((r) => {
				audience.newsletter = { subscribed: r.subscribed, email: r.email };
				return r.subscribed
					? T("Done! You're subscribed.")
					: T("You're unsubscribed. Come back any time.");
			});
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || ""))
			return Promise.reject(new Error(T("That doesn't look like an email address.")));
		return turnstileToken().then((t) =>
			api("POST", "/subscribe", {
				action: "subscribe",
				email: email,
				name: stored.name || undefined,
				turnstile: t || undefined,
			}).then(() => {
				stored = save({ nlDone: true });
				return T("Check your inbox to confirm.");
			}),
		);
	}
	/** The sign-up part: a button for a known visitor, an email field for anyone else. */
	function signupEl(onDone) {
		var known = nlKnown();
		var err = h("div", { class: "err" });
		var fail = (e) => {
			err.textContent = e.message;
			err.classList.add("on");
		};
		if (known) {
			var btn = h("button", {
				type: "button",
				class: known.subscribed ? "btn ghost" : "btn",
				text: known.subscribed
					? T("Unsubscribe")
					: T("Subscribe as {x}").replace("{x}", known.email),
				onclick: () => {
					btn.disabled = true;
					subscribeNl(known.subscribed ? "unsubscribe" : "subscribe")
						.then(onDone)
						.catch((e) => {
							btn.disabled = false;
							fail(e);
						});
				},
			});
			return h("div", null, [btn, err]);
		}
		if (!cfg.newsletter.signup) return null;
		if (stored.nlDone) return h("p", { class: "ok", text: T("Check your inbox to confirm.") });
		var email = h("input", {
			class: "in",
			type: "email",
			placeholder: T("you@example.com"),
			autocomplete: "email",
			required: true,
			"aria-label": T("Your email"),
			value: stored.email || "",
		});
		var go = h("button", { class: "btn", type: "submit", text: T("Subscribe") });
		var f = h("form", null, [h("div", { class: "row" }, [email, go]), err]);
		f.addEventListener("submit", (e) => {
			e.preventDefault();
			go.disabled = true;
			subscribeNl("subscribe", email.value.trim())
				.then(onDone)
				.catch((e2) => {
					go.disabled = false;
					fail(e2);
				});
		});
		return f;
	}
	function newsletterCard() {
		var n = cfg.newsletter;
		var known = nlKnown();
		var kids = [
			h("button", {
				type: "button",
				class: "x",
				"aria-label": T("Close"),
				html: svg(ICON.close, 14),
				onclick: () => {
					nlOpen = false;
					stored = save({ nlDismissed: true });
					renderCards();
				},
			}),
			h("div", { class: "nh" }, [
				h("span", { html: svg(ICON.mail, 16) }),
				h("b", { text: n.name }),
			]),
		];
		if (n.description) kids.push(h("p", { class: "nd", text: n.description }));
		if (n.latest)
			kids.push(
				h("a", { class: "latest", href: n.latest.url, target: "_blank", rel: "noopener" }, [
					h("small", { text: T("Latest issue") }),
					h("b", { text: n.latest.title }),
				]),
			);
		if (nlNote) kids.push(h("p", { class: "state", text: nlNote }));
		else if (known) {
			var st = h("p", { class: "state" });
			if (known.subscribed) {
				var parts = T("You're subscribed as {x}.").split("{x}");
				st.appendChild(document.createTextNode(parts[0]));
				st.appendChild(h("b", { text: known.email }));
				st.appendChild(document.createTextNode(parts[1] || ""));
			} else st.textContent = T("You're not subscribed yet.");
			kids.push(st);
		}
		if (!nlNote || known)
			kids.push(
				signupEl((words) => {
					nlNote = words;
					renderCards();
				}),
			);
		if (n.archive)
			kids.push(
				h("div", { class: "more" }, [
					h("a", {
						class: "link",
						href: n.archive,
						target: "_blank",
						rel: "noopener",
						text: T("All issues"),
					}),
				]),
			);
		return h("div", { class: "card nl" }, kids);
	}

	// ── A banner or pop-up on the page (the chat's messages with that style) ──

	var placed = null;
	function closePlacement() {
		if (placed) placed.remove();
		placed = null;
		document.removeEventListener("keydown", escPlacement, true);
	}
	function escPlacement(e) {
		if (e.key === "Escape") closePlacement();
	}
	function showPlacement(hit) {
		closePlacement();
		var p = hit.p;
		var modal = p.style === "popup";
		var actions = h("div", { class: "pa" });
		if (p.button)
			actions.appendChild(
				h("a", {
					class: "btn",
					href: p.button.url,
					text: p.button.label,
					onclick: () => {
						closePlacement();
					},
				}),
			);
		if (p.signup && cfg.newsletter) {
			var s = signupEl((words) => {
				s.replaceWith(h("span", { class: "ok", text: words }));
			});
			if (s) actions.appendChild(s);
		}
		if (modal && !p.button && !(p.signup && cfg.newsletter))
			actions.appendChild(
				h("button", {
					type: "button",
					class: "btn",
					text: T("Chat with us"),
					onclick: () => {
						closePlacement();
						state.popup = hit;
						render();
						openPanel();
					},
				}),
			);
		var box = h("div", { class: "pbox" }, [
			p.title ? h("b", { class: "pt", text: p.title }) : null,
			h("span", { class: "px", text: p.text }),
			actions.childNodes.length ? actions : null,
			h("button", {
				type: "button",
				class: "x",
				"aria-label": T("Close"),
				html: svg(ICON.close, 16),
				onclick: () => {
					closePlacement();
				},
			}),
		]);
		placed = modal
			? h(
					"div",
					{
						class: "modal",
						role: "dialog",
						"aria-modal": "true",
						"aria-label": p.title || cfg.title,
					},
					[box],
				)
			: h("div", { class: "bar", role: "region", "aria-label": p.title || cfg.title }, [box]);
		if (modal)
			placed.addEventListener("click", (e) => {
				if (e.target === placed) closePlacement();
			});
		else box.style.cssText = "display:contents";
		root.appendChild(placed);
		document.addEventListener("keydown", escPlacement, true);
		emit("popup", { style: p.style, title: p.title || null });
	}

	// A closed chat (by the team, or the visitor): how did it go, and another one. Writing again
	// reopens it.
	var rateStep = {};
	function endedCard() {
		var x = state.conversation;
		var kids = [
			h("div", { class: "endt" }, [
				h("span", { html: svg(ICON.check, 15) }),
				h("b", { text: T("This chat has ended") }),
			]),
		];
		if (cfg.survey) {
			kids = kids.concat(surveyKids(x));
		} else if (cfg.ask_rating) {
			if (x.rating == null) {
				kids.push(h("p", { text: T("How did we do?") }));
				kids.push(
					h(
						"div",
						{ class: "faces" },
						FACES.map((f, i) =>
							h("button", {
								type: "button",
								class: "face",
								title: T(f[1]),
								"aria-label": T(f[1]),
								text: f[0],
								onclick: () => {
									rateIt(i + 1);
								},
							}),
						),
					),
				);
			} else {
				var face = (FACES[x.rating - 1] || FACES[4])[0];
				kids.push(
					h("div", { class: "done" }, [
						h("span", { style: "font-size:22px;line-height:1", text: face }),
						h("b", { text: T("Thanks for your rating!") }),
					]),
				);
				if (rateStep[x.id] === "comment") kids.push(commentForm(x));
			}
		}
		kids.push(h("div", { class: "hint", text: T("Write again to reopen it, or:") }));
		kids.push(
			h(
				"button",
				{
					type: "button",
					class: "btn wide ghost",
					onclick: () => {
						newConversation();
					},
				},
				[h("span", { html: svg(ICON.plus, 16) }), T("Start a new chat")],
			),
		);
		return h("div", { class: "card" }, kids);
	}
	function commentForm(x) {
		var field = h("input", {
			class: "in",
			type: "text",
			maxlength: "2000",
			placeholder: T("Anything else to tell us?"),
			"aria-label": T("Anything else to tell us?"),
		});
		var f = h("form", { class: "row", style: "margin-top:10px" }, [
			field,
			h("button", { class: "btn", type: "submit", text: T("Send") }),
		]);
		f.addEventListener("submit", (e) => {
			e.preventDefault();
			var text = field.value.trim();
			rateStep[x.id] = "done";
			renderCards();
			if (!text || cfg.preview) return;
			api("POST", "/rate", { rating: x.rating, comment: text }).catch(() => {});
		});
		return f;
	}
	// The chat's survey (an NPS, say), in place of the faces: one tap, then maybe a comment.
	function surveyKids(x) {
		var s = cfg.survey;
		var answered = (stored.surveyed || {})[x.id];
		if (answered == null) {
			var scale =
				s.kind === "nps"
					? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
					: s.kind === "csat"
						? [1, 2, 3, 4, 5]
						: s.options.map((_, i) => i);
			var out = [
				h("p", { text: s.question }),
				h(
					"div",
					{ class: "svs " + s.kind, role: "group", "aria-label": s.question },
					scale.map((v) =>
						h("button", {
							type: "button",
							class: "sv",
							text: s.kind === "choice" ? s.options[v] : String(v),
							onclick: () => {
								answerSurvey(v);
							},
						}),
					),
				),
			];
			if (s.kind !== "choice" && (s.low || s.high))
				out.push(
					h("div", { class: "sve" }, [
						h("span", { text: s.low || "" }),
						h("span", { text: s.high || "" }),
					]),
				);
			return out;
		}
		var done = [h("div", { class: "done" }, [h("b", { text: s.thanks })])];
		if (rateStep[x.id] === "comment" && s.comment) done.push(surveyComment(x, answered));
		return done;
	}
	function surveyComment(x, value) {
		var s = cfg.survey;
		var field = h("input", {
			class: "in",
			type: "text",
			maxlength: "2000",
			placeholder: s.comment,
			"aria-label": s.comment,
		});
		var f = h("form", { class: "row", style: "margin-top:10px" }, [
			field,
			h("button", { class: "btn", type: "submit", text: T("Send") }),
		]);
		f.addEventListener("submit", (e) => {
			e.preventDefault();
			var text = field.value.trim();
			rateStep[x.id] = "done";
			renderCards();
			if (!text || cfg.preview) return;
			api("POST", "/survey", { value: value, comment: text }).catch(() => {});
		});
		return f;
	}
	function answerSurvey(v) {
		var x = state.conversation;
		var mark = (val) => {
			var all = stored.surveyed || {};
			if (val == null) delete all[x.id];
			else all[x.id] = val;
			stored = save({ surveyed: all });
		};
		mark(v);
		rateStep[x.id] = "comment";
		renderCards();
		scrollDown();
		if (cfg.preview) return;
		api("POST", "/survey", { value: v }).catch(() => {
			mark(null);
			delete rateStep[x.id];
			renderCards();
		});
	}
	function rateIt(n) {
		var x = state.conversation;
		x.rating = n;
		rateStep[x.id] = "comment";
		renderCards();
		scrollDown();
		if (cfg.preview) return;
		api("POST", "/rate", { rating: n }).catch(() => {
			x.rating = null;
			delete rateStep[x.id];
			renderCards();
		});
	}
	/** The visitor asks for a person (an agent has the chat). */
	function askPerson() {
		var x = state.conversation;
		x.with_agent = false;
		renderCards();
		api("POST", "/handoff", {})
			.then((r) => {
				if (state.conversation && state.conversation.id === r.conversation.id) {
					state.conversation = r.conversation;
					renderCards();
				}
			})
			.catch((e) => {
				x.with_agent = true;
				renderCards();
				sayLocally(e.message);
			});
	}

	/** The visitor ends the chat (the ⋯ menu). */
	function endIt() {
		var x = state.conversation;
		x.status = "resolved";
		render();
		if (cfg.preview) return;
		api("POST", "/end", {})
			.then((r) => {
				if (state.conversation && state.conversation.id === r.conversation.id) {
					state.conversation = r.conversation;
					renderCards();
					syncMenu();
				}
			})
			.catch((e) => {
				x.status = "open";
				render();
				sayLocally(e.message);
			});
	}

	/** The chat as a text file, from what's on screen. */
	function transcript() {
		var when = (at) => {
			try {
				return new Date(at).toLocaleString(LANG === "es" ? "es-MX" : [], {
					dateStyle: "medium",
					timeStyle: "short",
				});
			} catch (_) {
				return at;
			}
		};
		var out = [cfg.title, ""];
		state.messages.forEach((m) => {
			if (m.pending || m.failed || m.local) return;
			var who =
				m.author === "visitor"
					? T("You")
					: m.author === "system"
						? "—"
						: m.name || cfg.title;
			out.push("[" + when(m.at) + "] " + who + ": " + (m.text || ""));
			(m.files || []).forEach((f) => {
				out.push("    " + f.filename + (f.url ? " " + f.url : ""));
			});
		});
		var url = URL.createObjectURL(
			new Blob([out.join("\n") + "\n"], { type: "text/plain;charset=utf-8" }),
		);
		var name =
			String(cfg.title || "Chat")
				.replace(/[\\/:*?"<>|]+/g, "")
				.trim() || "Chat";
		var a = h("a", { href: url, download: name + " chat.txt", style: "display:none" });
		root.appendChild(a);
		a.click();
		a.remove();
		setTimeout(() => {
			URL.revokeObjectURL(url);
		}, 10000);
	}

	// ── Past conversations ─────────────────────────────────────────────────────

	/** This chat goes first in the browser's list of the visitor's chats (at most 20). */
	function remember() {
		if (!stored.token || !state.conversation || cfg.preview) return;
		var past = stored.past || [];
		if (past[0] && past[0].t === stored.token) return;
		var id = state.conversation.id;
		past = past.filter((p) => p.t !== stored.token && p.id !== id);
		past.unshift({ t: stored.token, id: id });
		stored = save({ past: past.slice(0, 20) });
	}
	function forget(token) {
		stored = save({ past: (stored.past || []).filter((p) => p.t !== token) });
	}
	var hasPast = () =>
		!!identity || (stored.past || []).some((p) => p.t !== stored.token) || !!cfg.preview;

	function showHistory() {
		remember();
		panel.classList.add("histv");
		historyEl.textContent = "";
		var listEl = h("div", { class: "hl" }, [
			h("div", { class: "hempty", text: T("Loading…") }),
		]);
		historyEl.appendChild(
			h("div", { class: "hh" }, [
				h("button", {
					class: "hb",
					type: "button",
					"aria-label": T("Back"),
					html: svg(ICON.back, 20),
					onclick: hideHistory,
				}),
				h("b", { text: T("Your conversations") }),
			]),
		);
		historyEl.appendChild(listEl);
		historyEl.appendChild(
			h("div", { class: "hf" }, [
				h(
					"button",
					{
						type: "button",
						class: "btn wide",
						onclick: () => {
							hideHistory();
							newConversation();
						},
					},
					[h("span", { html: svg(ICON.plus, 16) }), T("New conversation")],
				),
			]),
		);
		var tokens = (stored.past || []).map((p) => p.t);
		var got = cfg.preview
			? Promise.resolve({
					conversations: [
						{
							id: "p",
							ref: null,
							status: "open",
							snippet: "Hi! Do you have rooms for this weekend?",
							at: new Date().toISOString(),
						},
						{
							id: "q",
							ref: null,
							status: "resolved",
							snippet: "Can I bring my dog?",
							at: new Date(Date.now() - 9 * 86400000).toISOString(),
						},
					],
				})
			: api("POST", "/history", { tokens: tokens, identity: identity || undefined });
		got.then((r) => {
			var found = {};
			r.conversations.forEach((x) => {
				if (x.ref != null) found[x.ref] = true;
			});
			if (!cfg.preview)
				stored = save({ past: (stored.past || []).filter((_, i) => found[i]) });
			listEl.textContent = "";
			var current = state.conversation && state.conversation.id;
			if (!r.conversations.length)
				listEl.appendChild(
					h("div", { class: "hempty", text: T("No other conversations yet") }),
				);
			r.conversations.forEach((x) => {
				listEl.appendChild(
					h(
						"button",
						{
							type: "button",
							class: "hi" + (x.id === current ? " cur" : ""),
							onclick: () => {
								openPast(x, tokens);
							},
						},
						[
							logoEl("av"),
							h("span", { class: "hx" }, [
								h("b", { text: x.snippet || T("Conversation") }),
								h("small", {
									text:
										(x.at ? fmtDay(x.at) + ", " + fmtTime(x.at) + " · " : "") +
										(x.id === current
											? T("This one")
											: x.status === "resolved"
												? T("Ended")
												: T("Open")),
								}),
							]),
						],
					),
				);
			});
		}).catch((e) => {
			listEl.textContent = "";
			listEl.appendChild(h("div", { class: "hempty", text: e.message }));
		});
	}
	function hideHistory() {
		panel.classList.remove("histv");
		historyEl.textContent = "";
		scrollDown();
	}

	// ── In-widget Help Center (Intercom-style searchable & readable Help tab) ──

	var helpTimer = null;
	var helpCache = null;
	var newsCache = null;
	var newsSeenKey = STORE + ":news_seen";
	var REACTION_EMOJIS = ["🎉", "❤️", "🔥", "👍"];
	function showMessagesTab() {
		panel.classList.remove("helpm");
		tabMsg.classList.add("on");
		tabHelp.classList.remove("on");
		tabNews.classList.remove("on");
		scrollDown();
	}
	function showHelpTab() {
		hideHistory();
		panel.classList.add("helpm");
		tabHelp.classList.add("on");
		tabMsg.classList.remove("on");
		tabNews.classList.remove("on");
		renderHelpList("");
	}
	function emitNews() {
		try {
			window.dispatchEvent(
				new CustomEvent("mailroom-chat:news", {
					detail: {
						count: newsCache ? newsCache.length : 0,
						unseen: newsDot.style.display !== "none",
					},
				}),
			);
		} catch (_) {}
	}
	function showNewsTab() {
		hideHistory();
		panel.classList.add("helpm");
		tabNews.classList.add("on");
		tabMsg.classList.remove("on");
		tabHelp.classList.remove("on");
		newsDot.style.display = "none";
		if (newsCache && newsCache.length) {
			try {
				localStorage.setItem(newsSeenKey, newsCache[0].id);
			} catch (_) {}
		}
		emitNews();
		renderNewsList();
	}
	function loadUpdates() {
		if (cfg.preview) return;
		api("GET", "/updates")
			.then((r) => {
				if (r && r.active_incident) {
					var inc = r.active_incident;
					var banner = h(
						"a",
						{
							href: inc.url,
							target: "_blank",
							rel: "noopener noreferrer",
							style: "display:block;padding:8px 14px;background:#f59e0b;color:#111;font-size:12.5px;font-weight:600;text-decoration:none;border-bottom:1px solid rgba(0,0,0,.08)",
						},
						["⚠ " + inc.title + " (" + T(inc.status) + ") ↗"],
					);
					if (head && head.parentNode)
						head.parentNode.insertBefore(banner, head.nextSibling);
				}
				var rows = (r && r.updates) || [];
				if (!rows.length) {
					newsCache = [];
					emitNews();
					return;
				}
				newsCache = rows;
				tabNews.style.display = "";
				panel.classList.add("hashelp");
				try {
					var seen = localStorage.getItem(newsSeenKey);
					if (seen !== rows[0].id) newsDot.style.display = "inline-block";
				} catch (_) {
					newsDot.style.display = "inline-block";
				}
				emitNews();
			})
			.catch(() => {});
	}
	var lastCtxPath = "";
	function sendVisitorContext() {
		if (cfg.preview || !stored.token) return;
		var curPath = location.pathname;
		if (curPath === lastCtxPath) return;
		lastCtxPath = curPath;
		var ua = navigator.userAgent || "";
		var browser = /Edg\//.test(ua)
			? "Edge"
			: /Chrome\//.test(ua)
				? "Chrome"
				: /Firefox\//.test(ua)
					? "Firefox"
					: /Safari\//.test(ua)
						? "Safari"
						: "Browser";
		var os = /Mac OS/.test(ua)
			? "macOS"
			: /Windows/.test(ua)
				? "Windows"
				: /iPhone|iPad/.test(ua)
					? "iOS"
					: /Android/.test(ua)
						? "Android"
						: /Linux/.test(ua)
							? "Linux"
							: "";
		var tz = "";
		try {
			tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
		} catch (_) {}
		api("POST", "/context", {
			page: (location.origin + location.pathname).slice(0, 500),
			title: (document.title || "").slice(0, 160),
			browser: browser,
			os: os,
			timezone: tz,
			viewport: window.innerWidth + "x" + window.innerHeight,
		}).catch(() => {});
	}
	function makeReactsBar(u) {
		var reactedKey = STORE + ":react:" + u.id;
		return h(
			"div",
			{ style: "display:flex;flex-wrap:wrap;gap:6px;margin-top:10px" },
			REACTION_EMOJIS.map((em) => {
				var count = (u.reactions && u.reactions[em]) || 0;
				var btn = h(
					"button",
					{
						type: "button",
						style: "display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;border:1px solid var(--line);background:var(--panel);color:var(--text);font-size:12px;cursor:pointer",
						onclick: (ev) => {
							ev.stopPropagation();
							try {
								if (localStorage.getItem(reactedKey + ":" + em)) return;
								localStorage.setItem(reactedKey + ":" + em, "1");
							} catch (_) {}
							u.reactions = u.reactions || {};
							u.reactions[em] = (u.reactions[em] || 0) + 1;
							btn.textContent = em + " " + u.reactions[em];
							btn.style.borderColor = "var(--accent)";
							api("POST", "/react", { id: u.id, emoji: em }).catch(() => {});
						},
					},
					[count > 0 ? em + " " + count : em],
				);
				return btn;
			}),
		);
	}
	function renderNewsDetail(u) {
		helpEl.textContent = "";
		var dateStr = u.published_at
			? new Date(u.published_at).toLocaleDateString(LANG === "es" ? "es" : undefined, {
					day: "numeric",
					month: "long",
					year: "numeric",
				})
			: "";
		var back = h(
			"button",
			{
				type: "button",
				style: "display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:500;color:var(--accent);background:none;border:0;padding:0;cursor:pointer",
				onclick: () => renderNewsList(),
			},
			["← " + T("Back")],
		);
		helpEl.appendChild(h("div", { class: "hh" }, [back]));
		var bodyBox = h("div", {
			style: "padding:14px 16px 20px;overflow-y:auto;flex:1;min-height:0",
		});
		if (dateStr)
			bodyBox.appendChild(
				h("div", {
					style: "font-size:12px;color:var(--muted);margin-bottom:4px",
					text: dateStr,
				}),
			);
		bodyBox.appendChild(
			h("div", {
				style: "font-size:16px;font-weight:600;line-height:1.35;color:var(--text);margin-bottom:12px",
				text: u.title,
			}),
		);
		var content = h("div", {
			style: "font-size:13.5px;line-height:1.55;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere",
		});
		content.appendChild(linkify(u.body || u.summary || ""));
		bodyBox.appendChild(content);
		bodyBox.appendChild(makeReactsBar(u));
		helpEl.appendChild(bodyBox);
	}
	function renderNewsList() {
		helpEl.textContent = "";
		var listEl = h("div", { class: "hl" }, []);
		helpEl.appendChild(h("div", { class: "hh" }, [h("b", { text: T("What’s new") })]));
		helpEl.appendChild(listEl);
		var rows = newsCache || [];
		if (!rows.length) {
			listEl.appendChild(h("div", { class: "hempty", text: T("No updates yet.") }));
			return;
		}
		rows.forEach((u) => {
			var dateStr = u.published_at
				? new Date(u.published_at).toLocaleDateString(LANG === "es" ? "es" : undefined, {
						month: "short",
						day: "numeric",
					})
				: "";
			var reactsBar = makeReactsBar(u);
			var card = h(
				"div",
				{
					class: "hi",
					style: "display:block;cursor:pointer",
					onclick: () => renderNewsDetail(u),
				},
				[
					dateStr
						? h("div", { class: "hcat", style: "margin-bottom:2px", text: dateStr })
						: null,
					h("div", {
						style: "font-weight:600;color:var(--text);margin-bottom:4px;line-height:1.35",
						text: u.title,
					}),
					u.summary
						? h("div", {
								style: "font-size:12.5px;color:var(--muted);line-height:1.45",
								text: u.summary,
							})
						: null,
					reactsBar,
				],
			);
			listEl.appendChild(card);
		});
	}
	function renderHelpList(initialQ) {
		helpEl.textContent = "";
		var searchIn = h("input", {
			type: "search",
			value: initialQ || "",
			placeholder: T("Search for help…"),
			"aria-label": T("Search for help…"),
		});
		var listEl = h("div", { class: "hl" }, [
			h("div", { class: "hempty", text: T("Loading…") }),
		]);
		helpEl.appendChild(h("div", { class: "hsearch" }, [searchIn]));
		helpEl.appendChild(listEl);
		helpEl.appendChild(
			h("div", { class: "hf" }, [
				h(
					"button",
					{
						type: "button",
						class: "btn wide",
						onclick: () => {
							showMessagesTab();
							input.focus();
						},
					},
					[T("Still need help? Send us a message")],
				),
			]),
		);
		function fetchArticles(q) {
			if (!q && helpCache) return draw(helpCache);
			if (cfg.preview) {
				var sample = [
					{
						id: "p1",
						category: "Getting started",
						title: "How billing & plans work",
						description: "Upgrade, downgrade, or download invoices anytime.",
						text: "You can manage your subscription and download PDF invoices from Settings at any time.",
						url: cfg.help ? cfg.help.url : "#",
					},
				];
				return draw(sample);
			}
			api(
				"GET",
				"/articles?limit=10" +
					(lang ? "&lang=" + encodeURIComponent(lang) : "") +
					(q ? "&q=" + encodeURIComponent(q) : ""),
			)
				.then((r) => {
					var rows = (r && r.articles) || [];
					if (!q) helpCache = rows;
					draw(rows);
				})
				.catch(() => {
					listEl.textContent = "";
					listEl.appendChild(h("div", { class: "hempty", text: T("No articles found") }));
				});
		}
		function draw(rows) {
			listEl.textContent = "";
			if (!rows.length) {
				listEl.appendChild(h("div", { class: "hempty", text: T("No articles found") }));
				return;
			}
			rows.forEach((a) => {
				listEl.appendChild(
					h(
						"button",
						{
							type: "button",
							class: "hi",
							onclick: () => {
								renderHelpArticle(a, searchIn.value);
							},
						},
						[
							h("span", { class: "hx" }, [
								h("b", { text: a.title }),
								h("small", {
									text: a.description || a.category || "",
								}),
							]),
						],
					),
				);
			});
		}
		searchIn.addEventListener("input", () => {
			clearTimeout(helpTimer);
			var q = searchIn.value.trim();
			helpTimer = setTimeout(() => fetchArticles(q), 200);
		});
		fetchArticles(initialQ || "");
	}
	function renderHelpArticle(article, prevQ) {
		helpEl.textContent = "";
		helpEl.appendChild(
			h("div", { class: "hh" }, [
				h("button", {
					class: "hb",
					type: "button",
					"aria-label": T("Back"),
					html: svg(ICON.back, 20),
					onclick: () => renderHelpList(prevQ),
				}),
				h("b", { text: article.category || T("Help center") }),
			]),
		);
		var content = h("div", { class: "hbody" }, [
			article.category ? h("div", { class: "hcat", text: article.category }) : null,
			h("h3", { class: "htitle", text: article.title }),
			h("div", { text: article.text || article.description || "" }),
			article.url
				? h("div", { style: "margin-top:14px" }, [
						h("a", {
							class: "link",
							href: article.url,
							target: "_blank",
							rel: "noopener noreferrer",
							text: T("Open full page") + " ↗",
						}),
					])
				: null,
		]);
		helpEl.appendChild(content);
		helpEl.appendChild(
			h("div", { class: "hf" }, [
				h(
					"button",
					{
						type: "button",
						class: "btn wide",
						onclick: () => {
							showMessagesTab();
							input.focus();
						},
					},
					[T("Still need help? Send us a message")],
				),
			]),
		);
	}
	function openPast(x, tokens) {
		if (cfg.preview || (state.conversation && x.id === state.conversation.id))
			return hideHistory();
		var t = x.ref != null ? tokens[x.ref] : null;
		if (t) return switchTo(t, null);
		if (!identity) return;
		api("POST", "/identify", { identity: identity, conversation: x.id })
			.then((r) => {
				if (r.token) switchTo(r.token, r);
			})
			.catch((e) => {
				sayLocally(e.message);
				hideHistory();
			});
	}
	/** Another of the visitor's chats, in place of this one. */
	function switchTo(token, loaded) {
		remember();
		disconnect();
		stored = save({
			token: token,
			last: Date.now(),
			emailJustSaved: false,
			emailDismissed: false,
		});
		state.conversation = loaded ? loaded.conversation : null;
		state.messages = [];
		state.typing = null;
		state.awayShown = true;
		hideHistory();
		if (loaded) merge(loaded.messages || []);
		else render();
		refresh().then(remember);
		connect();
	}

	// The ⋯ menu: what the visitor can do with this chat. With nothing to offer (before the first
	// message, with no address to write to), its button isn't shown at all.
	function syncMenu() {
		var any = menuItems().length > 0;
		menuBtn.style.display = any ? "" : "none";
		if (!any) menu.classList.remove("on");
	}
	function buildMenu() {
		menu.textContent = "";
		var items = menuItems();
		for (var i = 0; i < items.length; i++)
			((it) => {
				menu.appendChild(
					h(
						"button",
						{
							type: "button",
							role: "menuitem",
							onclick: () => {
								menu.classList.remove("on");
								it.run();
							},
						},
						[
							h("span", { class: "mi", html: svg(it.icon, 18) }),
							h("span", { text: it.text }),
						],
					),
				);
			})(items[i]);
	}
	function menuItems() {
		var items = [];
		if (state.conversation)
			items.push({
				icon: ICON.plus,
				text: T("Start a new conversation"),
				run: () => {
					newConversation();
				},
			});
		if (state.conversation && !ended() && cfg.allow_end)
			items.push({
				icon: ICON.end,
				text: T("End chat"),
				run: () => {
					endIt();
				},
			});
		if (cfg.launcher === "auto")
			items.push({
				icon: ICON.close,
				text: T("Hide chat"),
				run: () => {
					hideBubble();
				},
			});
		if (hasPast())
			items.push({
				icon: ICON.history,
				text: T("Past conversations"),
				run: () => {
					showHistory();
				},
			});
		if (state.messages.some((m) => !m.local && !m.pending && !m.failed))
			items.push({
				icon: ICON.download,
				text: T("Download transcript"),
				run: () => {
					transcript();
				},
			});
		if (state.conversation && cfg.ask_email !== "off" && !verified())
			items.push({
				icon: ICON.mail,
				text:
					state.conversation.visitor && state.conversation.visitor.email
						? T("Change my email")
						: T("Get replies by email"),
				run: () => {
					stored = save({ emailDismissed: false, emailJustSaved: false });
					if (state.conversation.visitor) state.conversation.visitor.email = null;
					renderCards();
					scrollDown();
				},
			});
		if (cfg.help)
			items.push({
				icon: ICON.help,
				text: T("Help center"),
				run: () => {
					showHelpTab();
				},
			});
		if (cfg.newsletter)
			items.push({
				icon: ICON.mail,
				text: cfg.newsletter.name || T("Newsletter"),
				run: () => {
					nlOpen = true;
					renderCards();
					scrollDown();
				},
			});
		if (cfg.address && !verified())
			items.push({
				icon: ICON.mail,
				text: T("Email ") + cfg.address,
				run: () => {
					// The mail app, from this page: a new tab for a mailto: stays blank.
					location.href = "mailto:" + cfg.address;
				},
			});
		return items;
	}
	document.addEventListener("click", () => {
		menu.classList.remove("on");
	});
	panel.addEventListener("click", (e) => {
		if (!menu.contains(e.target) && e.target !== menuBtn) menu.classList.remove("on");
	});

	function scrollDown() {
		requestAnimationFrame(() => {
			body.scrollTop = body.scrollHeight;
		});
	}

	function setComposer() {
		var blocked = needEmail();
		input.disabled = blocked;
		fileInput.accept = (cfg.files && cfg.files.accept) || "";
		attachBtn.disabled = blocked;
		attachBtn.style.display = cfg.files ? "" : "none";
		sendBtn.disabled = blocked || !input.value.trim() || state.sending;
	}

	function setBanner(text) {
		banner.textContent = text || "";
		banner.classList.toggle("on", !!text);
	}

	// ── Opening and closing ────────────────────────────────────────────────────

	function openPanel() {
		if (state.open) return;
		state.open = true;
		opener = document.activeElement;
		if (!stored.ever || stored.hidden) stored = save({ ever: true, hidden: false });
		root.classList.add("open", "ever");
		launcher.setAttribute("aria-expanded", "true");
		launcher.setAttribute("aria-label", T("Close chat"));
		nudge.classList.remove("on");
		setUnread(0);
		render();
		setComposer();
		if (stored.token && !cfg.preview) {
			refresh();
			connect();
		}
		setTimeout(() => {
			if (window.innerWidth > 480) input.focus();
		}, 120);
		markSeen();
		if (window.innerWidth <= 480) lockScroll(true);
		emit("open");
	}
	/** Puts the bubble away ("auto" only) until the chat's opened again or the team writes. */
	function hideBubble() {
		if (cfg.launcher !== "auto") return;
		stored = save({ hidden: true });
		if (state.open) closePanel();
		else if (opener && opener.focus && document.contains(opener)) opener.focus();
		root.className = rootClass();
		emit("hide");
	}
	function showBubble() {
		if (!stored.hidden) return;
		stored = save({ hidden: false });
		root.className = rootClass();
	}

	function closePanel() {
		if (!state.open) return;
		state.open = false;
		root.className = rootClass();
		root.classList.remove("open");
		launcher.setAttribute("aria-expanded", "false");
		launcher.setAttribute("aria-label", T("Open chat"));
		menu.classList.remove("on");
		lockScroll(false);
		stopTyping();
		// Back to what opened it: the launcher, or the page's own button when there's none.
		var noBubble = cfg.launcher === "hidden" || (cfg.launcher === "auto" && stored.hidden);
		if (noBubble && opener && opener.focus && document.contains(opener)) opener.focus();
		else launcher.focus();
		emit("close");
	}
	function toggle() {
		if (state.open) closePanel();
		else openPanel();
	}
	var savedOverflow = null;
	function lockScroll(on) {
		if (on && savedOverflow === null) {
			savedOverflow = document.documentElement.style.overflow;
			document.documentElement.style.overflow = "hidden";
		} else if (!on && savedOverflow !== null) {
			document.documentElement.style.overflow = savedOverflow;
			savedOverflow = null;
		}
	}
	panel.addEventListener("keydown", (e) => {
		if (e.key === "Escape") {
			e.stopPropagation();
			closePanel();
		}
	});

	function setUnread(n) {
		var was = state.unread;
		// The team wrote: the bubble comes back with the count.
		if (n > (was || 0)) showBubble();
		state.unread = n;
		badge.textContent = n > 9 ? "9+" : String(n);
		badge.classList.toggle("on", n > 0);
		if (was !== n) emit("unread", { count: n });
	}
	/** Tells the page: mailroom-chat:open, :close, :unread ({ count }) on window. */
	function emit(name, detail) {
		try {
			window.dispatchEvent(
				new CustomEvent("mailroom-chat:" + name, { detail: detail || {} }),
			);
		} catch (_) {}
	}

	function showNudge(m) {
		if (state.open || cfg.preview) return;
		nudgeAv.textContent = "";
		if (m.avatar) nudgeAv.appendChild(h("img", { src: m.avatar, alt: "" }));
		else if (m.name) nudgeAv.textContent = initial(m.name);
		else {
			var l = logoEl("av");
			nudgeAv.appendChild(l.firstChild || document.createTextNode(initial(cfg.title)));
		}
		nudgeWho.textContent = m.name || cfg.title;
		nudgeWhat.textContent = m.text || (m.files && m.files.length ? T("Sent a file") : "");
		nudge.classList.add("on");
	}

	// ── Talking to Mailroom ────────────────────────────────────────────────────

	function api(method, path, body, isForm) {
		var headers = {};
		if (stored.token) headers.authorization = "Bearer " + stored.token;
		if (body && !isForm) headers["content-type"] = "application/json";
		return fetch(cfg.api + path, {
			method: method,
			headers: headers,
			body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
			credentials: "omit",
			mode: "cors",
		}).then((r) =>
			r
				.json()
				.catch(() => ({}))
				.then((j) => {
					if (!r.ok) {
						var code = j.error && j.error.code;
						var e = new Error(
							(LANG === "es" && code && ES_ERRORS[code]) ||
								(j.error && j.error.message) ||
								T("Something went wrong"),
						);
						e.status = r.status;
						e.code = j.error && j.error.code;
						throw e;
					}
					return j;
				}),
		);
	}

	function merge(list2) {
		for (var i = 0; i < list2.length; i++) add(list2[i], true);
		render();
	}

	/** Adds a line (or replaces its pending copy); true when it's new. */
	function add(m, quiet) {
		for (var i = 0; i < state.messages.length; i++) {
			var x = state.messages[i];
			if (x.id === m.id || (m.client_id && x.client_id === m.client_id)) {
				state.messages[i] = m;
				if (!quiet) render();
				return false;
			}
		}
		state.messages.push(m);
		state.messages.sort((a, b) => {
			if (!a.at) return 1;
			if (!b.at) return -1;
			return a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
		});
		if (!quiet) render();
		return true;
	}

	function lastId() {
		for (var i = state.messages.length - 1; i >= 0; i--)
			if (!state.messages[i].pending && !state.messages[i].failed && !state.messages[i].local)
				return state.messages[i].id;
		return null;
	}

	function refresh() {
		if (!stored.token) return Promise.resolve();
		var after = lastId();
		return api("GET", "/messages" + (after ? "?after=" + encodeURIComponent(after) : ""))
			.then((r) => {
				state.conversation = r.conversation;
				var fresh = 0;
				for (var i = 0; i < r.messages.length; i++) {
					var m = r.messages[i];
					if (add(m, true) && m.author !== "visitor" && after) fresh++;
				}
				if (fresh && !state.open) {
					setUnread(state.unread + fresh);
					showNudge(r.messages[r.messages.length - 1]);
				}
				save({ last: Date.now() });
				remember();
				render();
				setComposer();
			})
			.catch((e) => {
				if (e.status === 401) endChat(true);
			});
	}

	/** Leaves this chat (it stays in the visitor's past ones; `gone`: it was deleted). */
	function endChat(gone) {
		if (gone) forget(stored.token);
		else remember();
		stored = save({
			token: null,
			conversation: null,
			emailJustSaved: false,
			emailDismissed: false,
		});
		state.conversation = null;
		state.messages = [];
		state.awayShown = false;
		state.popup = null;
		suggested = null;
		disconnect();
		render();
		setComposer();
	}
	function newConversation() {
		endChat();
		input.focus();
	}

	/**
	 * Identity verification: the website says who is signed in. Their chat on this browser gets
	 * their details; someone else's is forgotten (another person signed in here); with none, their
	 * latest chat from any browser comes back.
	 */
	var identifying = null;
	function identifyNow() {
		if (!identity || cfg.preview) return Promise.resolve();
		var mine = identity;
		identifying = api("POST", "/identify", { identity: mine })
			.then((r) => {
				if (mine !== identity) return;
				if (r.status === "other_person") {
					// Someone else signed in on this browser: none of the earlier chats are listed.
					endChat(true);
					stored = save({ past: [] });
					return identifyNow();
				}
				if (r.status === "none") {
					if (stored.token) endChat(true);
					return;
				}
				if (r.token) stored = save({ token: r.token, last: Date.now() });
				state.conversation = r.conversation;
				merge(r.messages || []);
				save({ last: Date.now() });
				remember();
				connect();
				renderCards();
				setComposer();
			})
			.catch(() => {})
			.then(() => {
				identifying = null;
			});
		return identifying;
	}

	// Typing: the team sees "typing…" (and the words, Intercom-style) as the visitor writes.
	var typingTimer = null;
	var lastTypingSent = 0;
	var typingTrail = null;
	function sendTyping() {
		typingTrail = null;
		if (!state.ws || state.ws.readyState !== 1) return;
		lastTypingSent = Date.now();
		state.ws.send(
			JSON.stringify({ type: "typing", on: true, text: input.value.slice(0, 500) }),
		);
	}
	// At most every 400 ms, the latest words always going last.
	function typing() {
		if (!state.ws || state.ws.readyState !== 1) return;
		var wait = 400 - (Date.now() - lastTypingSent);
		if (wait <= 0) sendTyping();
		else if (!typingTrail) typingTrail = setTimeout(sendTyping, wait);
		clearTimeout(typingTimer);
		typingTimer = setTimeout(stopTyping, 3500);
	}
	function stopTyping() {
		clearTimeout(typingTimer);
		clearTimeout(typingTrail);
		typingTrail = null;
		if (lastTypingSent && state.ws && state.ws.readyState === 1)
			state.ws.send(JSON.stringify({ type: "typing", on: false }));
		lastTypingSent = 0;
	}

	var seenTimer = null;
	function markSeen() {
		if (!state.open || document.hidden || !stored.token || cfg.preview) return;
		clearTimeout(seenTimer);
		seenTimer = setTimeout(() => {
			if (state.ws && state.ws.readyState === 1)
				state.ws.send(JSON.stringify({ type: "seen" }));
			else api("POST", "/seen", {}).catch(() => {});
		}, 800);
	}
	document.addEventListener("visibilitychange", () => {
		if (!document.hidden) {
			markSeen();
			if (stored.token && (state.open || recent())) {
				connect();
				refresh();
			}
		}
	});

	function recent() {
		return stored.last && Date.now() - stored.last < 2 * 86400000;
	}

	// ── Sending ────────────────────────────────────────────────────────────────

	var turnstileReady = null;
	function turnstileToken() {
		if (!cfg.turnstile) return Promise.resolve("");
		if (!turnstileReady)
			turnstileReady = new Promise((resolve, reject) => {
				if (window.turnstile) return resolve(window.turnstile);
				var s = document.createElement("script");
				s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
				s.async = true;
				s.onload = () => {
					var tries = 0;
					(function wait() {
						if (window.turnstile) resolve(window.turnstile);
						else if (tries++ > 50) reject(new Error("Couldn't load the robot check"));
						else setTimeout(wait, 100);
					})();
				};
				s.onerror = () => {
					turnstileReady = null;
					reject(new Error("Couldn't load the robot check"));
				};
				document.head.appendChild(s);
			});
		return turnstileReady.then(
			(ts) =>
				new Promise((resolve, reject) => {
					tsBox.textContent = "";
					// Turnstile draws into the page, not a shadow root: a box of its own beside ours.
					var holder = document.getElementById("mailroom-chat-ts-" + KEY);
					if (!holder) {
						holder = h("div", { id: "mailroom-chat-ts-" + KEY });
						holder.style.cssText =
							"position:fixed;z-index:2147483001;bottom:calc(" +
							((cfg.offset_y || 20) + 150) +
							"px);" +
							(cfg.position === "left" ? "left" : "right") +
							":" +
							((cfg.offset_x || 20) + 40) +
							"px";
						document.body.appendChild(holder);
					}
					holder.textContent = "";
					var done = false;
					var timer = setTimeout(() => {
						if (!done) reject(new Error("The robot check took too long; try again"));
					}, 30000);
					ts.render(holder, {
						sitekey: cfg.turnstile,
						appearance: "interaction-only",
						theme: dark ? "dark" : "light",
						callback: (t) => {
							done = true;
							clearTimeout(timer);
							holder.textContent = "";
							resolve(t);
						},
						"error-callback": () => {
							done = true;
							clearTimeout(timer);
							reject(new Error("We couldn't check you're not a robot; try again"));
						},
					});
				}),
		);
	}

	function send(text, topic) {
		text = (text || "").trim();
		if (!text || state.sending) return;
		// Writing in a closed chat reopens it (the server does too).
		if (ended()) state.conversation.status = "open";
		if (cfg.preview) {
			state.previewUsed = true;
			return previewSend(text);
		}
		var m = {
			id: "local-" + uuid(),
			client_id: uuid(),
			author: "visitor",
			text: text,
			files: [],
			at: new Date().toISOString(),
			pending: true,
			topic: topic == null ? undefined : topic,
		};
		add(m);
		deliver(m);
	}

	function deliver(m) {
		m.pending = true;
		m.failed = false;
		render();
		state.sending = !stored.token;
		setComposer();
		// A signed-in person's earlier chat may be coming back: write in it, not a new one.
		var p = (identifying || Promise.resolve()).then(() =>
			stored.token
				? api("POST", "/messages", { text: m.text, client_id: m.client_id })
				: (identity ? Promise.resolve("") : turnstileToken()).then((t) =>
						api("POST", "/start", {
							text: m.text,
							client_id: m.client_id,
							turnstile: t,
							email: stored.email || undefined,
							name: stored.name || undefined,
							identity: identity || undefined,
							topic: m.topic,
							popup: state.popup ? state.popup.i : undefined,
							page: location.href,
						}),
					),
		);
		p.then((r) => {
			state.sending = false;
			if (r.token) {
				stored = save({ token: r.token, last: Date.now() });
				state.conversation = r.conversation;
				merge(r.messages);
				remember();
				connect();
				afterFirst();
				if (m.topic == null) suggest(m.text);
				// Files picked before there was a chat go now.
				waiting.splice(0).forEach(upload);
			} else {
				add(r.message);
				save({ last: Date.now() });
			}
			setComposer();
		}).catch((e) => {
			state.sending = false;
			if (e.status === 401 && stored.token) {
				// The chat ended (deleted, expired): start a new one with this message.
				endChat(true);
				add(m);
				return deliver(m);
			}
			m.pending = false;
			m.failed = true;
			m.error = e.message;
			render();
			setComposer();
		});
	}
	function retry(m) {
		// A file that didn't go: sent again from the start (it's a new line).
		if (m.retryFile) {
			state.messages = state.messages.filter((x) => x !== m);
			render();
			return upload(m.retryFile);
		}
		deliver(m);
	}

	/** After the first message: the away note when nobody's connected, then the email card. */
	// The help center's articles that may answer the first message, while a person is on the way.
	var suggested = null;
	function answered() {
		return state.messages.some(
			(x) => x.author !== "visitor" && x.author !== "system" && !x.local,
		);
	}
	function suggest(text) {
		if (!cfg.help || !text || cfg.preview) return;
		api(
			"GET",
			"/articles?record=1" +
				(lang ? "&lang=" + encodeURIComponent(lang) : "") +
				"&q=" +
				encodeURIComponent(String(text).slice(0, 500)),
		)
			.then((r) => {
				if (!r.articles || !r.articles.length || answered()) return;
				suggested = r.articles;
				renderCards();
				scrollDown();
			})
			.catch(() => {});
	}
	function suggestCard() {
		return h("div", { class: "card sug" }, [
			h("p", { text: T("While you wait, these may help:") }),
			h(
				"div",
				{ class: "sl" },
				suggested.map((a) =>
					h("a", { href: a.url, target: "_blank", rel: "noopener" }, [
						h("b", { text: a.title }),
						a.description ? h("span", { text: a.description }) : null,
					]),
				),
			),
			h("a", {
				class: "link",
				href: cfg.help.url,
				target: "_blank",
				rel: "noopener",
				text: T("All help articles"),
			}),
		]);
	}

	function afterFirst() {
		setTimeout(() => {
			// Outside business hours it's said even when someone happens to be here.
			var hs = hoursNow();
			var closed = !!(hs && !hs.open && hs.at);
			if (state.awayShown || !cfg.away || (teamOnline && !closed)) return;
			state.awayShown = true;
			var has = state.messages.some((x) => x.author !== "visitor");
			if (!has)
				add({
					id: "away",
					local: true,
					author: "system",
					text: closed ? cfg.away + " " + backText(hs.at) + "." : cfg.away,
					files: [],
					at: new Date().toISOString(),
				});
		}, 1500);
	}

	/** Files picked before the chat started: sent once it has (it starts with their names). */
	var waiting = [];

	function sayLocally(text) {
		add({
			id: "local-" + uuid(),
			local: true,
			author: "system",
			text: text,
			files: [],
			at: new Date().toISOString(),
		});
	}

	/**
	 * A big photo, made smaller before it's sent: at most 2400px a side, re-encoded (JPEG stays
	 * JPEG; PNG and WebP become WebP where the browser can write it). Kept only when smaller.
	 * GIFs (maybe animated) and anything else go as they are.
	 */
	function shrink(file) {
		var type = file.type;
		var can =
			(type === "image/jpeg" || type === "image/png" || type === "image/webp") &&
			window.createImageBitmap &&
			file.size > 300 * 1024;
		if (!can) return Promise.resolve(file);
		return createImageBitmap(file)
			.then((bmp) => {
				var max = 2400;
				var scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
				var c = document.createElement("canvas");
				c.width = Math.round(bmp.width * scale);
				c.height = Math.round(bmp.height * scale);
				c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
				if (bmp.close) bmp.close();
				var out = type === "image/jpeg" ? "image/jpeg" : "image/webp";
				return new Promise((resolve) => {
					c.toBlob((b) => resolve(b), out, 0.85);
				});
			})
			.then((b) => {
				if (
					!b ||
					b.size >= file.size ||
					(b.type !== "image/jpeg" && b.type !== "image/webp")
				)
					return file;
				var ext = b.type === "image/jpeg" ? ".jpg" : ".webp";
				var name = file.name.replace(/\.[^.]*$/, "") + ext;
				return new File([b], name, { type: b.type });
			})
			.catch(() => file);
	}

	/** The website's own upload function (MailroomChat.upload or MailroomChatSettings.upload),
	 * when this chat takes links: the app uploads the file itself and returns its link. */
	function appUpload() {
		if (!cfg.files || !cfg.files.links) return null;
		var fn = (window.MailroomChat && window.MailroomChat.upload) || preset.upload;
		return typeof fn === "function" ? fn : null;
	}

	function sendFile(file) {
		if (!file || cfg.preview || needEmail()) return;
		if (!cfg.files) return sayLocally(T("This chat doesn't take files."));
		shrink(file).then(upload);
	}

	function upload(file) {
		var maxMb = (cfg.files && cfg.files.max_mb) || 10;
		if (file.size > maxMb * 1024 * 1024)
			return sayLocally(T("Files up to {x} MB, please.").replace("{x}", maxMb));
		if (!stored.token) {
			waiting.push(file);
			if (!state.sending) send(file.name);
			return;
		}
		var m = {
			id: "local-" + uuid(),
			client_id: uuid(),
			author: "visitor",
			text: "",
			files: [{ id: "f", filename: file.name, size: file.size, image: false }],
			at: new Date().toISOString(),
			pending: true,
		};
		add(m);
		var hook = appUpload();
		(hook
			? // The website's app keeps the file (its own bucket) and gives back its link.
				Promise.resolve()
					.then(() => hook(file))
					.then((got) => {
						var link = typeof got === "string" ? got : got && got.url;
						if (!link) throw new Error(T("Something went wrong"));
						return api("POST", "/links", {
							url: String(link),
							filename: (got && (got.filename || got.name)) || file.name,
							content_type: (got && got.content_type) || file.type,
							size: file.size,
							client_id: m.client_id,
						});
					})
			: (() => {
					var fd = new FormData();
					fd.append("file", file);
					fd.append("client_id", m.client_id);
					return api("POST", "/files", fd, true);
				})()
		)
			.then((r) => {
				add(r.message);
			})
			.catch((e) => {
				m.pending = false;
				m.failed = true;
				m.error = e.message;
				m.retryFile = file;
				render();
			});
	}

	form.addEventListener("submit", (e) => {
		e.preventDefault();
		var t = input.value;
		if (!t.trim() || needEmail()) return;
		input.value = "";
		grow();
		stopTyping();
		send(t);
		setComposer();
	});
	input.addEventListener("keydown", (e) => {
		if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
			e.preventDefault();
			form.requestSubmit
				? form.requestSubmit()
				: form.dispatchEvent(new Event("submit", { cancelable: true }));
		}
	});
	function grow() {
		input.style.height = "auto";
		input.style.height = Math.min(input.scrollHeight, 132) + "px";
	}
	input.addEventListener("input", () => {
		grow();
		setComposer();
		if (input.value.trim()) typing();
		else stopTyping();
	});
	input.addEventListener("paste", (e) => {
		var items = (e.clipboardData && e.clipboardData.files) || [];
		if (items.length) {
			e.preventDefault();
			for (var i = 0; i < items.length; i++) sendFile(items[i]);
		}
	});
	fileInput.addEventListener("change", () => {
		for (var i = 0; i < fileInput.files.length; i++) sendFile(fileInput.files[i]);
		fileInput.value = "";
	});
	var dragDepth = 0;
	panel.addEventListener("dragenter", (e) => {
		if (!e.dataTransfer || [].indexOf.call(e.dataTransfer.types, "Files") < 0) return;
		dragDepth++;
		drop.classList.add("on");
	});
	panel.addEventListener("dragleave", () => {
		dragDepth = Math.max(0, dragDepth - 1);
		if (!dragDepth) drop.classList.remove("on");
	});
	panel.addEventListener("dragover", (e) => {
		e.preventDefault();
	});
	panel.addEventListener("drop", (e) => {
		e.preventDefault();
		dragDepth = 0;
		drop.classList.remove("on");
		var files = (e.dataTransfer && e.dataTransfer.files) || [];
		for (var i = 0; i < files.length; i++) sendFile(files[i]);
	});

	// ── Live ───────────────────────────────────────────────────────────────────

	var teamOnline = false;
	var pingTimer = null;
	var retryTimer = null;

	function connect() {
		if (cfg.preview || !stored.token || !window.WebSocket) return startPolling();
		if (state.ws && (state.ws.readyState === 0 || state.ws.readyState === 1)) return;
		clearTimeout(retryTimer);
		var url =
			cfg.api.replace(/^http/, "ws") + "/live?token=" + encodeURIComponent(stored.token);
		var ws;
		try {
			ws = new WebSocket(url);
		} catch (_) {
			return startPolling();
		}
		state.ws = ws;
		ws.onopen = () => {
			var reconnected = state.wsTries > 0;
			state.wsTries = 0;
			setBanner("");
			stopPolling();
			clearInterval(pingTimer);
			pingTimer = setInterval(() => {
				if (ws.readyState === 1) ws.send('{"type":"ping"}');
			}, 25000);
			if (reconnected) refresh();
			markSeen();
		};
		ws.onmessage = (e) => {
			var ev;
			try {
				ev = JSON.parse(e.data);
			} catch (_) {
				return;
			}
			if (ev.type === "message" && ev.message) {
				var m = ev.message;
				var isNew = add(m);
				if (m.author !== "visitor") {
					state.typing = null;
					renderTyping();
					if (isNew) {
						if (state.open && !document.hidden) markSeen();
						else {
							setUnread(state.unread + 1);
							showNudge(m);
						}
					}
				}
				save({ last: Date.now() });
			} else if (ev.type === "typing" && ev.role === "team") {
				state.typing = ev.on ? { name: ev.name, avatar: ev.avatar || null } : null;
				renderTyping();
				if (ev.on) scrollDown();
				clearTimeout(state.typingTimer);
				if (ev.on)
					state.typingTimer = setTimeout(() => {
						state.typing = null;
						renderTyping();
					}, 8000);
			} else if (ev.type === "hello") {
				teamOnline = !!ev.team_online;
			} else if (ev.type === "conversation") {
				if (state.conversation && state.conversation.status !== ev.status) {
					state.conversation.status = ev.status;
					renderCards();
					syncMenu();
					scrollDown();
				}
			} else if (ev.type === "handoff" && state.conversation) {
				state.conversation.with_agent = false;
				renderCards();
			} else if (ev.type === "team_seen" && state.conversation) {
				state.conversation.team_seen_at = ev.at;
				if (seenLine() !== seenId) render();
			} else if (ev.type === "visitor" && state.conversation) {
				state.conversation.visitor = ev.visitor;
				renderCards();
			} else if (ev.type === "deleted") {
				endChat(true);
			}
		};
		ws.onclose = (e) => {
			clearInterval(pingTimer);
			if (state.ws === ws) state.ws = null;
			if (e.code === 4000 || !stored.token) return;
			state.wsTries++;
			if (state.wsTries >= 4) startPolling();
			if (state.open && state.wsTries > 1) setBanner("Reconnecting…");
			var wait = Math.min(30000, 1000 * 2 ** (state.wsTries - 1));
			if (!document.hidden) retryTimer = setTimeout(connect, wait);
		};
	}
	function disconnect() {
		clearTimeout(retryTimer);
		clearInterval(pingTimer);
		stopPolling();
		if (state.ws) {
			var ws = state.ws;
			state.ws = null;
			try {
				ws.close(1000);
			} catch (_) {}
		}
	}
	function startPolling() {
		if (state.poll || cfg.preview || !stored.token) return;
		state.poll = setInterval(() => {
			if (document.hidden) return;
			if (!state.open && Math.random() < 0.75) return;
			refresh();
		}, 4000);
	}
	function stopPolling() {
		clearInterval(state.poll);
		state.poll = null;
	}
	window.addEventListener("online", () => {
		setBanner("");
		if (stored.token) connect();
	});
	window.addEventListener("offline", () => {
		if (state.open) setBanner("You're offline");
	});

	// ── Preview (the dashboard's settings page) ────────────────────────────────

	var previewReplyTimer = null;
	function previewSend(text) {
		add({
			id: "p" + uuid(),
			author: "visitor",
			text: text,
			files: [],
			at: new Date().toISOString(),
		});
		clearTimeout(previewReplyTimer);
		state.typing = { name: "Alex" };
		renderTyping();
		scrollDown();
		previewReplyTimer = setTimeout(() => {
			state.typing = null;
			add({
				id: "p" + uuid(),
				author: "team",
				name: "Alex",
				text: "This is a preview: on your site, your team answers here.",
				files: [],
				at: new Date().toISOString(),
			});
		}, 1400);
	}
	// The page sends the settings a few times (until the widget is there): the same ones again
	// change nothing, so nothing is redrawn.
	var lastDesign = null;
	function applyDesign(next) {
		var json = JSON.stringify(next);
		if (json === lastDesign) return;
		lastDesign = json;
		for (var k in next) cfg[k] = next[k];
		LANG = cfg.language === "es" ? "es" : "en";
		dark = isDark();
		var rc = rootClass();
		if (root.className !== rc) root.className = rc;
		var sheet = css(cfg);
		if (style.textContent !== sheet) style.textContent = sheet;
		head.querySelector(".ht b").textContent = cfg.title;
		renderStatus();
		renderTeam();
		var lg = head.querySelector(".logo");
		var nl = logoEl("logo");
		if (lg && !lg.isEqualNode(nl)) lg.replaceWith(nl);
		input.placeholder = cfg.placeholder || T("Write a message…");
		var lc = "launcher" + (cfg.launcher === "label" ? " label" : "");
		if (launcher.className !== lc) launcher.className = lc;
		var ic = launcher.querySelector(".ic");
		var icon = launcherIcon();
		if (ic._src !== icon) {
			ic.innerHTML = icon;
			ic._src = icon;
		}
		var lt = launcher.querySelector(".lt");
		if (cfg.launcher === "label") {
			if (!lt)
				launcher.insertBefore(
					h("span", { class: "lt", text: cfg.launcher_text || "Chat" }),
					badge,
				);
			else lt.textContent = cfg.launcher_text || "Chat";
		} else if (lt) lt.remove();
		note.textContent = cfg.retention
			? T("Chats are deleted {x} after the last message.").replace(
					"{x}",
					retentionText(cfg.retention),
				)
			: "";
		render();
	}
	if (cfg.preview) {
		state.messages = [
			{
				id: "p1",
				author: "visitor",
				text: "Hi! Do you have rooms for this weekend?",
				files: [],
				at: new Date(Date.now() - 4 * 60000).toISOString(),
			},
			{
				id: "p2",
				author: "team",
				name: "Alex",
				text: "Hi! Yes, we do. For how many people?",
				files: [],
				at: new Date(Date.now() - 3 * 60000).toISOString(),
			},
		];
		var lastView = null;
		window.addEventListener("message", (e) => {
			if (!e.data) return;
			if (e.data.type === "mailroom-chat-design") applyDesign(e.data.config || {});
			// What the preview shows: the chat open, closed, or the greeting popped up.
			if (e.data.type === "mailroom-chat-view" && e.data.view !== lastView) {
				lastView = e.data.view;
				state.previewUsed = false;
				nudge.classList.remove("on");
				// "ended": the chat closed, asking for the rating.
				state.conversation =
					e.data.view === "ended"
						? { id: "preview", status: "resolved", rating: null }
						: null;
				delete rateStep.preview;
				if (stored.surveyed && stored.surveyed.preview != null) {
					delete stored.surveyed.preview;
					stored = save({ surveyed: stored.surveyed });
				}
				hideHistory();
				render();
				if (e.data.view === "open" || e.data.view === "ended") openPanel();
				else {
					closePanel();
					if (e.data.view === "nudge") {
						cfg.preview = false;
						var first = (cfg.popups || []).find((x) => x && x.text);
						showNudge({
							name: null,
							text: (first && first.text) || cfg.greeting || "Hi! How can we help?",
						});
						cfg.preview = true;
					}
				}
			}
		});
	}

	// ── Start ──────────────────────────────────────────────────────────────────

	function mount() {
		if (!document.body) return setTimeout(mount, 50);
		document.body.appendChild(host);
		renderStatus();
		renderTeam();
		// Opening and closing time come round while the page is open.
		setInterval(renderStatus, 60000);
		render();
		setComposer();
		if (cfg.preview) {
			openPanel();
			return;
		}
		if (identity) {
			identifyNow();
			loadAudience();
		} else if (stored.token && recent()) {
			refresh();
			connect();
		}
		loadUpdates();
		sendVisitorContext();
		setInterval(sendVisitorContext, 5000);
		if (location.hash === "#mailroom-chat") openPanel();
		else greetLater();
		if ((cfg.popups || []).length) {
			checkPopups();
			setInterval(checkPopups, 1000);
		}
	}
	/** The greeting pops up by the launcher after a while (once a visit, never mid-chat). */
	// ── Pop-up messages on chosen pages ────────────────────────────────────────

	/** "/pricing", "/blog/*", or a host and path ("shop.example.com/cart*"). */
	function pageMatches(pattern) {
		var pat = String(pattern || "")
			.trim()
			.replace(/^https?:\/\//i, "");
		if (!pat) return false;
		var target = pat.charAt(0) === "/" ? location.pathname : location.host + location.pathname;
		var re = new RegExp(
			"^" + pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "/?$",
			"i",
		);
		return re.test(target);
	}
	/** The first message for this page (and, when it's for a segment, for this person). */
	function popupHere() {
		var list = cfg.popups || [];
		for (var i = 0; i < list.length; i++) {
			var p = list[i];
			if (!p || !p.text || !(p.pages || []).some(pageMatches)) continue;
			if (p.targeted && !(audience && (audience.popups || []).indexOf(i) >= 0)) continue;
			return { i: i, text: p.text, after: Number(p.after) || 0, p: p };
		}
		return null;
	}
	var popupPath = null;
	var popupTimer = null;
	/** On a page with a pop-up (each page change too, for sites that don't reload): once a visit. */
	function checkPopups() {
		if (cfg.preview || location.pathname === popupPath) return;
		popupPath = location.pathname;
		clearTimeout(popupTimer);
		var hit = popupHere();
		if (!hit) return;
		var key = STORE + ":popup:" + hit.i + ":" + hit.text.length;
		try {
			if (sessionStorage.getItem(key)) return;
		} catch (_) {}
		popupTimer = setTimeout(() => {
			// Not over a chat they're having.
			if (state.open || (stored.token && recent()) || location.pathname !== popupPath) return;
			try {
				sessionStorage.setItem(key, "1");
			} catch (_) {}
			if (hit.p.style === "banner" || hit.p.style === "popup") {
				showPlacement(hit);
				return;
			}
			state.popup = hit;
			render();
			showNudge({ name: null, text: hit.text });
		}, hit.after * 1000);
	}

	function greetLater() {
		var s = Number(cfg.nudge_after) || 0;
		if (s <= 0 || stored.token || !cfg.greeting || popupHere()) return;
		try {
			if (sessionStorage.getItem(STORE + ":greeted")) return;
		} catch (_) {}
		setTimeout(() => {
			if (state.open || stored.token) return;
			try {
				sessionStorage.setItem(STORE + ":greeted", "1");
			} catch (_) {}
			showNudge({ name: null, text: cfg.greeting });
		}, s * 1000);
	}
	mount();

	window.MailroomChat = {
		open: openPanel,
		openNews: () => {
			openPanel();
			showNewsTab();
		},
		news: () => ({
			count: newsCache ? newsCache.length : 0,
			unseen: newsDot.style.display !== "none",
		}),
		close: closePanel,
		toggle: toggle,
		/** Who the visitor is: { token } signed by the website's server (verified), or
		 * { email, name } (unverified), so they're not asked. */
		identify: (who) => {
			who = who || {};
			if (typeof who.token === "string") {
				var changed = who.token !== identity;
				identity = who.token;
				if (changed) {
					identifyNow();
					loadAudience();
				}
				return;
			}
			var patch = {};
			if (who.email) patch.email = String(who.email).trim();
			if (who.name) patch.name = String(who.name).trim();
			stored = save(patch);
			if (stored.token) api("POST", "/profile", patch).catch(() => {});
			renderCards();
			setComposer();
		},
		/** The person signed out: forget their chat on this browser (it stays theirs). */
		reset: () => {
			identity = null;
			audience = null;
			nlNote = null;
			closePlacement();
			closePanel();
			endChat();
			// Their chats aren't listed for whoever uses this browser next.
			stored = save({ email: null, name: null, ever: false, hidden: false, past: [] });
			root.className = rootClass();
			setUnread(0);
		},
		unread: () => state.unread,
		/** Set by the website to upload files itself: (file) => Promise<url | { url, filename? }>.
		 * Used only when the chat takes file links from its hosts. */
		upload: typeof preset.upload === "function" ? preset.upload : null,
		/** The page's theme: "light", "dark", or null to follow the widget's setting. */
		setTheme: (t) => {
			pageTheme = t === "dark" || t === "light" ? t : null;
			dark = isDark();
			root.className = rootClass();
		},
	};
	emit("ready");
}
