// Help: how it works, FAQ, keyboard shortcuts.
import { APP_VERSION, AGENT_VERSION, repoUrl } from '../version.js';
import { e, icon, modal } from '../ui.js';

const SHORTCUTS = [['/', 'Search everything'], ['n', 'New ticket'], ['r', 'Refresh from GitHub'], ['g then h', 'Home'], ['g then t', 'Tickets'], ['g then d', 'Devices'],
  ['g then c', 'Clients'], ['g then b', 'Time & billing'], ['g then r', 'Reports'], ['g then k', 'Knowledge base'], ['g then x', 'Scripts'], ['g then s', 'Settings'],
  ['Ctrl/⌘ + Enter', 'Post a ticket update'], ['Ctrl/⌘ + S', 'Save an article or script'], ['?', 'This list'], ['Esc', 'Close a dialog']];

const kbd = (k) => k.split(' then ').map((x) => `<kbd>${e(x)}</kbd>`).join(' then ');

export function shortcutsDialog() {
  modal({ title: 'Keyboard shortcuts', body: `<table class="tbl compact"><tbody>${SHORTCUTS.map(([k, d]) => `<tr><td class="nowrap">${kbd(k)}</td><td>${e(d)}</td></tr>`).join('')}</tbody></table>` });
}

const FAQ = [
  ['Where is my data?', 'In a private GitHub repository you own. Tickets are GitHub Issues; settings, device check-ins, scripts and articles are files in the repo. OpsBeacon has no server of its own — this console talks straight to GitHub from your browser.'],
  ['Who can see it?', 'Only people you give access to the private data repo. The console code is public, your data is not. Settings → Data repo warns you if the repo is ever public.'],
  ['How do I add another technician?', 'Invite them to the data repo on GitHub (repo Settings → Collaborators), add their username under Settings → Team, and have them create their own token in the setup guide.'],
  ['How do I get alerts on my phone?', 'Install the GitHub mobile app and turn on notifications for mentions. Then pick who gets @mentioned under Settings → Alerts. You can also add OpsBeacon to your home screen like an app.'],
  ['Why did a device go “offline”?', 'It hasn\'t checked in for 15 minutes (changeable under Settings → Team). Common causes: powered off, no internet, or its agent token expired or was deleted. Planned work? Use maintenance mode on the device.'],
  ['What does “SLA paused” mean?', 'The ticket is set to Waiting (on the client or a vendor), so the fix clock is stopped. Turn this off under Settings → SLA & hours.'],
  ['How often does the monitor run?', 'Every 30 minutes, which fits GitHub\'s free Actions allowance for private repos. Press “Run monitor now” under Settings → Data repo to run it on demand.'],
  ['How do I update agents?', 'Devices running an older agent show an “agent update” badge. Open the device → Settings → Update agent (the device must allow scripts), or reinstall with the Add device command.'],
  ['Is it safe to run scripts?', 'Agents only run scripts that are in your repo\'s script library, and only on devices installed with “Allow scripts”. Anyone with write access to the data repo can queue them, so treat that access like admin rights.'],
  ['Can I use it without the internet?', 'No — everything is stored on GitHub. Recently viewed pages load faster thanks to caching, but changes need a connection.'],
];

export async function render({ el }) {
  el.innerHTML = `
  <header class="page-head"><div><h1>Help</h1><p class="sub">OpsBeacon v${APP_VERSION} · agents v${AGENT_VERSION}</p></div>
    <div class="actions"><button class="btn" id="keys">${icon('help', 16)} Keyboard shortcuts</button><a class="btn" href="${e(repoUrl())}" target="_blank" rel="noopener">${icon('external', 16)} Source code</a></div></header>
  <section class="grid-3">
    <div class="panel"><h2>${icon('ticket', 15)} Service desk</h2><p class="small">Tickets with priorities, SLA clocks (pausing while waiting, optional business hours), time tracking with a timer, quick replies, templates, client contacts, monthly reports and billing totals.</p></div>
    <div class="panel"><h2>${icon('device', 15)} Monitoring</h2><p class="small">Agents on Windows and Raspberry Pi/Linux report health every 5 minutes: CPU, memory, disks (with a “full in N days” forecast), updates, security, RAID, services, network checks and a daily inventory.</p></div>
    <div class="panel"><h2>${icon('bolt', 15)} Automation</h2><p class="small">A GitHub Action opens a ticket for each new alert, closes it when the problem clears, reopens it if it comes back, escalates when it gets worse, and flags SLA breaches.</p></div>
  </section>
  <div class="panel"><h2>How it fits together</h2>
    <ol class="steps">
      <li><h3>Agents check in</h3><p class="small muted">Every 5 minutes each device writes <code>devices/&lt;name&gt;.json</code> to your private data repo, reads its monitoring settings from <code>config.json</code>, and runs any queued scripts.</p></li>
      <li><h3>The monitor reacts</h3><p class="small muted">Every 30 minutes (or on demand) a GitHub Action turns alerts into tickets, auto-resolves them and checks every ticket's SLA.</p></li>
      <li><h3>You work tickets here</h3><p class="small muted">This console reads and writes the same repo with your token: tickets, time, settings, scripts and the knowledge base.</p></li>
    </ol></div>
  <div class="panel"><h2>Common questions</h2>${FAQ.map(([q, a]) => `<details class="job"><summary><b>${e(q)}</b></summary><p class="small" style="margin:8px 0 2px">${e(a)}</p></details>`).join('')}</div>
  <div class="panel"><h2>Getting started</h2><p>New here? The <a href="#/setup">setup guide</a> takes about 10 minutes and works from a phone. Want to look around first? You're probably already in the demo — everything you see is sample data.</p></div>`;
  el.querySelector('#keys').addEventListener('click', shortcutsDialog);
}
