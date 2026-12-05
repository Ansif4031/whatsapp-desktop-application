const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

if (process.platform !== 'linux') {
  process.exit(0);
}

const appDir = path.resolve(__dirname, '..');
const applicationsDir = path.join(os.homedir(), '.local', 'share', 'applications');
const desktopFilePath = path.join(applicationsDir, 'whatsapp.desktop');
const electronBin = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron');
const iconPath = path.join(appDir, 'assets', 'icon.png');

const desktopEntry = `[Desktop Entry]
Name=WhatsApp
Comment=Standalone WhatsApp Desktop Application
Exec=${electronBin} ${appDir}
Path=${appDir}
Icon=${iconPath}
Type=Application
Terminal=false
StartupNotify=true
StartupWMClass=WhatsApp
Categories=Network;InstantMessaging;
`;

fs.mkdirSync(applicationsDir, { recursive: true });
fs.writeFileSync(desktopFilePath, desktopEntry, 'utf8');
fs.chmodSync(desktopFilePath, 0o755);

try {
  execFileSync('update-desktop-database', [applicationsDir], { stdio: 'ignore' });
} catch {
  // Optional if desktop-file-utils is not installed
}

console.log(`Created Linux desktop app entry: ${desktopFilePath}`);
