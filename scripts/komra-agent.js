#!/usr/bin/env node

/**
 * Komra System Data Collection Agent
 * Cross-platform agent for collecting system information
 * Supports Windows, Linux, and macOS
 */

const { exec, execFile, spawn } = require('child_process');
const { promisify } = require('util');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { createHash } = require('crypto');
const logSourceCatalog = require('../src/lib/logSourceCatalog.json');

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

class KomraAgent {
  constructor(options = {}) {
    // Priority: CLI arg > env var > local development server
    this.apiEndpoint = options.apiEndpoint || process.env.KOMRA_API_ENDPOINT || 'http://localhost:3000/api/agent/ingest';
    this.apiKey = options.apiKey || process.env.KOMRA_API_KEY;
    this.platform = os.platform();
    this.configPath = path.join(os.homedir(), '.komra-agent.json');
    this.logPath = path.join(os.homedir(), '.komra-agent.log');
  }

  log(message) {
    const timestamp = new Date().toISOString();
    const logMessage = `[${timestamp}] ${message}\n`;
    console.log(message);
    
    try {
      fs.appendFileSync(this.logPath, logMessage);
    } catch (error) {
      console.error('Failed to write to log file:', error.message);
    }
  }

  async loadConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        const config = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
        this.apiEndpoint = config.apiEndpoint || this.apiEndpoint;
        this.apiKey = config.apiKey || this.apiKey;
        return config;
      }
    } catch (error) {
      this.log(`Warning: Failed to load config: ${error.message}`);
    }
    return {};
  }

  async saveConfig(config) {
    try {
      fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2));
      this.log('Configuration saved successfully');
    } catch (error) {
      this.log(`Error: Failed to save config: ${error.message}`);
    }
  }

  async collectSystemData() {
    this.log('Starting system data collection...');
    
    try {
      const systemInfo = await this.getSystemInfo();
      const packages = await this.getInstalledPackages();
      const enabledSources = await this.getEnabledLogSources(systemInfo.hostname);
      const logCollection = await this.collectOsLogs(enabledSources);
      
      const machineData = {
        endpoint: systemInfo,
        packages,
        log_collection: logCollection,
        last_scan: new Date().toISOString()
      };

      this.log(`Collected data for ${systemInfo.hostname}:`);
      this.log(`  - OS: ${systemInfo.os_type} ${systemInfo.os_version}`);
      this.log(`  - Packages: ${packages.length}`);
      this.log(`  - Services: ${systemInfo.running_services.length}`);
      this.log(`  - OS log events: ${logCollection.events.length}`);

      return machineData;
    } catch (error) {
      this.log(`Error collecting system data: ${error.message}`);
      throw error;
    }
  }

  async getEnabledLogSources(hostname) {
    if (!this.apiKey) throw new Error('API key not configured');
    const url = new URL(this.apiEndpoint);
    url.searchParams.set('hostname', hostname);
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`Unable to load host log settings (HTTP ${response.status})`);
    const data = await response.json();
    const supported = new Set(Object.values(logSourceCatalog)
      .flatMap((family) => family.sources)
      .filter((source) => source.collectedByAgent)
      .map((source) => source.id));
    if (!Array.isArray(data.enabledSources) ||
        data.enabledSources.some((source) => typeof source !== 'string' || !supported.has(source))) {
      throw new Error('Invalid host log settings received from server');
    }
    return new Set(data.enabledSources);
  }

  async collectOsLogs(enabledSources) {
    const sources = {};
    const events = [];
    const family = this.platform === 'win32'
      ? 'windows'
      : this.platform === 'darwin'
        ? 'macos'
        : this.platform === 'linux'
          ? 'linux'
          : null;

    if (!family) {
      return {
        collected_at: new Date().toISOString(),
        policy_version: 1,
        sources,
        events,
      };
    }

    const collectors = {
      windows: [
        ['windows-system', () => this.getWindowsEventLogs('System')],
        ['windows-application', () => this.getWindowsEventLogs('Application')],
      ],
      linux: [
        ['linux-journal', () => this.getLinuxJournalLogs()],
      ],
      macos: [
        ['macos-unified', () => this.getMacUnifiedLogs()],
      ],
    };

    const recommendedSources = new Set(
      logSourceCatalog[family].sources
        .filter((source) => source.collectedByAgent)
        .map((source) => source.id)
    );
    for (const [source, collect] of collectors[family]) {
      if (!recommendedSources.has(source) || !enabledSources.has(source)) continue;
      try {
        const sourceEvents = await collect();
        sources[source] = { status: 'collected', event_count: sourceEvents.length };
        events.push(...sourceEvents);
      } catch (error) {
        const permissionError = /permission|access denied|not permitted/i.test(error.message);
        sources[source] = {
          status: permissionError ? 'permission_required' : 'unavailable',
          event_count: 0,
        };
        this.log(`Warning: Unable to collect ${source}: ${error.message}`);
      }
    }

    return {
      collected_at: new Date().toISOString(),
      policy_version: 1,
      sources,
      events,
    };
  }

  async getWindowsEventLogs(channel) {
    const script = [
      "$since = (Get-Date).AddHours(-24)",
      `$filter = @{ LogName = '${channel}'; StartTime = $since; Level = 1,2,3 }`,
      "try { Get-WinEvent -FilterHashtable $filter -MaxEvents 500 -ErrorAction Stop | Select-Object @{Name='TimeCreated';Expression={$_.TimeCreated.ToUniversalTime().ToString('o')}}, @{Name='RecordId';Expression={if ($null -ne $_.RecordId) { $_.RecordId.ToString() } else { $null }}}, LevelDisplayName, Id, ProviderName, Message | ConvertTo-Json -Compress } catch { if ($_.FullyQualifiedErrorId -like '*NoMatchingEventsFound*') { '[]' } else { throw } }",
    ].join('; ');
    const { stdout } = await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script,
    ], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    const rows = stdout.trim() ? JSON.parse(stdout) : [];
    const source = channel === 'System' ? 'windows-system' : 'windows-application';
    return (Array.isArray(rows) ? rows : [rows]).map((row) => ({
      source,
      occurred_at: new Date(row.TimeCreated).toISOString(),
      severity: this.normalizeLogSeverity(row.LevelDisplayName),
      message: String(row.Message || '').slice(0, 4000),
      metadata: {
        event_id: row.Id,
        provider: String(row.ProviderName || '').slice(0, 256),
        ...(row.RecordId != null ? { record_id: String(row.RecordId) } : {}),
        record_time: row.TimeCreated,
      },
    })).filter((event) => event.message);
  }

  async getLinuxJournalLogs() {
    const { stdout } = await execFileAsync('journalctl', [
      '--since=24 hours ago',
      '--priority=warning',
      '--output=json',
      '--no-pager',
      '--quiet',
      '-n',
      '500',
    ], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
    return stdout.split(/\r?\n/).filter(Boolean).map((line) => {
      const row = JSON.parse(line);
      const timestamp = Number(row.__REALTIME_TIMESTAMP);
      const occurredAt = Number.isSafeInteger(timestamp)
        ? new Date(Math.floor(timestamp / 1000))
        : null;
      return {
        source: 'linux-journal',
        occurred_at: occurredAt && !Number.isNaN(occurredAt.getTime())
          ? occurredAt.toISOString().replace('Z', `${String(timestamp % 1000).padStart(3, '0')}Z`)
          : '',
        severity: this.normalizeLogSeverity(row.PRIORITY),
        message: String(row.MESSAGE || '').slice(0, 4000),
        metadata: {
          process: String(row.SYSLOG_IDENTIFIER || row._COMM || '').slice(0, 256),
          unit: String(row._SYSTEMD_UNIT || '').slice(0, 256),
          event_id: String(row.MESSAGE_ID || '').slice(0, 256),
          ...(typeof row.__CURSOR === 'string' ? {
            record_id: createHash('sha256').update(row.__CURSOR).digest('hex'),
          } : {}),
        },
      };
    }).filter((event) => event.message && Number.isFinite(Date.parse(event.occurred_at)));
  }

  async getMacUnifiedLogs() {
    const child = spawn('/usr/bin/log', [
      'show',
      '--last',
      '24h',
      '--style',
      'ndjson',
      '--no-pager',
      '--predicate',
      'messageType == error OR messageType == fault',
    ], { timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
    const completion = new Promise((resolve) => {
      child.once('error', (error) => resolve({ error }));
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(0, 8192); });
    let rows;
    try {
      rows = await this.readMacLogRows(child.stdout);
    } catch (error) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await completion;
      throw error;
    }
    const result = await completion;
    if (result.error) throw result.error;
    if (result.code !== 0) {
      throw new Error(`macOS log query failed (${result.signal || result.code}): ${stderr.trim()}`);
    }
    return rows.map((row) => ({
      source: 'macos-unified',
      occurred_at: new Date(row.timestamp).toISOString(),
      severity: this.normalizeLogSeverity(row.messageType),
      message: String(row.eventMessage || '').slice(0, 4000),
      metadata: {
        process: String(row.process || '').slice(0, 256),
        subsystem: String(row.subsystem || '').slice(0, 256),
        category: String(row.category || '').slice(0, 256),
        event_id: String(row.eventType || '').slice(0, 256),
        record_time: String(row.timestamp || '').slice(0, 256),
      },
    })).filter((event) => event.message);
  }

  async readMacLogRows(stream) {
    const maxBytes = 8 * 1024 * 1024;
    const decoder = new StringDecoder('utf8');
    let pending = '';
    let retainedBytes = 0;
    const rows = [];
    const appendLine = (line) => {
      if (!line.trim()) return;
      const size = Buffer.byteLength(line, 'utf8');
      if (size > maxBytes) throw new Error('A macOS log event exceeds the collection buffer');
      const row = JSON.parse(line);
      if (row.eventType === 'finished') return;
      rows.push({ row, size });
      retainedBytes += size;
      while (rows.length > 500 || retainedBytes > maxBytes) {
        retainedBytes -= rows.shift().size;
      }
    };
    for await (const chunk of stream) {
      pending += decoder.write(chunk);
      let end;
      while ((end = pending.indexOf('\n')) !== -1) {
        appendLine(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
      if (Buffer.byteLength(pending, 'utf8') > maxBytes) {
        throw new Error('A macOS log event exceeds the collection buffer');
      }
    }
    pending += decoder.end();
    appendLine(pending);
    return rows.map(({ row }) => row);
  }

  normalizeLogSeverity(value) {
    const severity = String(value).toLowerCase();
    if (['critical', 'alert', 'emergency', 'fault', '0', '1', '2'].includes(severity)) return 'critical';
    if (['error', 'err', '3'].includes(severity)) return 'high';
    if (['warning', 'warn', '4'].includes(severity)) return 'medium';
    return 'low';
  }

  async getSystemInfo() {
    const networkInterfaces = os.networkInterfaces();
    const primaryInterface = this.getPrimaryNetworkInterface(networkInterfaces);
    
    return {
      hostname: os.hostname(),
      ip_address: primaryInterface?.address || 'unknown',
      os_type: await this.getOSType(),
      platform: this.platform,
      os_version: os.release(),
      architecture: os.arch(),
      cpu_info: os.cpus()[0]?.model || 'unknown',
      memory_total: os.totalmem(),
      resource_metrics: await this.getResourceMetrics(),
      disk_usage: await this.getDiskUsage(),
      network_interfaces: Object.entries(networkInterfaces).map(([name, interfaces]) => ({
        name,
        interfaces: interfaces?.map(iface => ({
          address: iface.address,
          family: iface.family,
          internal: iface.internal
        })) || []
      })),
      running_services: await this.getRunningServices(),
      environment: this.detectEnvironment()
    };
  }

  async getResourceMetrics() {
    const memoryTotal = os.totalmem();
    const memoryUsed = Math.max(0, memoryTotal - os.freemem());
    const [cpuUsage, disk] = await Promise.all([
      this.getCpuUsagePercent(),
      this.getDiskUsageMetrics()
    ]);

    return {
      cpu_usage_percent: cpuUsage,
      memory_usage_percent: memoryTotal > 0 ? (memoryUsed / memoryTotal) * 100 : 0,
      memory_used_bytes: memoryUsed,
      memory_total_bytes: memoryTotal,
      disk_usage_percent: disk?.usedPercent ?? null,
      disk_used_bytes: disk?.usedBytes ?? null,
      disk_total_bytes: disk?.totalBytes ?? null
    };
  }

  async getCpuUsagePercent() {
    const sample = () => os.cpus().reduce((totals, cpu) => ({
      idle: totals.idle + cpu.times.idle,
      total: totals.total + Object.values(cpu.times).reduce((sum, value) => sum + value, 0)
    }), { idle: 0, total: 0 });

    const start = sample();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const end = sample();
    const totalDelta = end.total - start.total;
    if (totalDelta <= 0) return null;

    const idleDelta = end.idle - start.idle;
    return Math.max(0, Math.min(100, ((totalDelta - idleDelta) / totalDelta) * 100));
  }

  async getDiskUsageMetrics() {
    try {
      const mountPath = this.platform === 'win32' ? process.cwd().slice(0, 3) : '/';
      const stats = await fs.promises.statfs(mountPath);
      const totalBytes = Number(stats.blocks) * Number(stats.bsize);
      const usedBytes = Math.max(
        0,
        (Number(stats.blocks) - Number(stats.bfree)) * Number(stats.bsize)
      );
      if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;

      return {
        usedPercent: (usedBytes / totalBytes) * 100,
        usedBytes,
        totalBytes
      };
    } catch (error) {
      this.log(`Warning: Unable to collect disk usage metrics: ${error.message}`);
      return null;
    }
  }

  async getInstalledPackages() {
    switch (this.platform) {
      case 'win32':
        return this.getWindowsPackages();
      case 'linux':
        return this.getLinuxPackages();
      case 'darwin':
        return this.getMacPackages();
      default:
        this.log(`Warning: Unsupported platform: ${this.platform}`);
        return [];
    }
  }

  async getWindowsPackages() {
    const packages = [];
    
    try {
      this.log('Collecting Windows packages...');
      
      // Get installed programs from registry
      const { stdout: registryOutput } = await execAsync(`
        Get-ItemProperty HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | 
        Where-Object {$_.DisplayName} | 
        Select-Object DisplayName, DisplayVersion, Publisher, InstallDate | 
        ConvertTo-Json
      `, { shell: 'powershell' });
      
      const registryPrograms = JSON.parse(registryOutput);
      const programsArray = Array.isArray(registryPrograms) ? registryPrograms : [registryPrograms];
      
      for (const program of programsArray) {
        if (program.DisplayName) {
          packages.push({
            name: program.DisplayName,
            version: program.DisplayVersion || 'unknown',
            vendor: program.Publisher,
            package_type: 'msi',
            installed_date: program.InstallDate
          });
        }
      }

    } catch (error) {
      this.log(`Error collecting Windows packages: ${error.message}`);
    }
    
    return packages;
  }

  async getLinuxPackages() {
    const packages = [];
    
    try {
      this.log('Collecting Linux packages...');
      
      // Try RPM-based systems first
      try {
        const { stdout: rpmOutput } = await execAsync(`rpm -qa --queryformat '%{NAME}|%{VERSION}|%{VENDOR}|%{INSTALLTIME}\\n'`);
        const rpmLines = rpmOutput.trim().split('\n');
        
        for (const line of rpmLines) {
          const [name, version, vendor, installTime] = line.split('|');
          if (name && version) {
            packages.push({
              name,
              version,
              vendor: vendor || undefined,
              package_type: 'rpm',
              installed_date: installTime ? new Date(parseInt(installTime) * 1000).toISOString() : undefined
            });
          }
        }
        this.log(`Found ${packages.length} RPM packages`);
      } catch {
        // Try DEB-based systems
        try {
          const { stdout: dpkgOutput } = await execFileAsync('dpkg-query', [
            '-W',
            '-f=${Package}|${Version}|${Maintainer}\\n'
          ]);
          const dpkgLines = dpkgOutput.trim().split('\n');
          
          for (const line of dpkgLines) {
            const [name, version, maintainer] = line.split('|');
            if (name && version) {
              packages.push({
                name,
                version,
                vendor: maintainer || undefined,
                package_type: 'deb'
              });
            }
          }
          this.log(`Found ${packages.length} DEB packages`);
        } catch {
          this.log('Warning: Neither RPM nor DEB package managers found');
        }
      }

    } catch (error) {
      this.log(`Error collecting Linux packages: ${error.message}`);
    }
    
    return packages;
  }

  async getMacPackages() {
    const packages = [];
    
    try {
      this.log('Collecting macOS packages...');
      
      // Get Homebrew packages
      try {
        const { stdout: brewOutput } = await execAsync(`brew list --versions`);
        const brewLines = brewOutput.trim().split('\n');
        
        for (const line of brewLines) {
          const parts = line.split(' ');
          if (parts.length >= 2) {
            packages.push({
              name: parts[0],
              version: parts.slice(1).join(' '),
              package_type: 'brew',
              description: 'Homebrew package'
            });
          }
        }
        this.log(`Found ${packages.length} Homebrew packages`);
      } catch {
        this.log('Homebrew not found or not accessible');
      }

      // Get installed applications
      try {
        const { stdout: appsOutput } = await execAsync(`find /Applications -maxdepth 2 -name "*.app" -type d`);
        const appPaths = appsOutput.trim().split('\n');
        
        for (const appPath of appPaths) {
          const appName = appPath.split('/').pop()?.replace('.app', '');
          if (appName) {
            packages.push({
              name: appName,
              version: 'unknown',
              package_type: 'dmg',
              description: 'macOS Application'
            });
          }
        }
        this.log(`Found ${appPaths.length} macOS applications`);
      } catch (error) {
        this.log(`Error getting macOS applications: ${error.message}`);
      }

    } catch (error) {
      this.log(`Error collecting macOS packages: ${error.message}`);
    }
    
    return packages;
  }

  async getDiskUsage() {
    try {
      switch (this.platform) {
        case 'win32':
          const { stdout: winDisk } = await execAsync(`Get-WmiObject -Class Win32_LogicalDisk | Select-Object DeviceID, Size, FreeSpace | ConvertTo-Json`, { shell: 'powershell' });
          return JSON.parse(winDisk);
        case 'linux':
        case 'darwin':
          const { stdout: unixDisk } = await execAsync(`df -h | grep -E '^/dev/'`);
          return { raw: unixDisk };
        default:
          return {};
      }
    } catch {
      return {};
    }
  }

  async getRunningServices() {
    try {
      switch (this.platform) {
        case 'win32':
          const { stdout: winServices } = await execAsync(`Get-Service | Where-Object {$_.Status -eq "Running"} | Select-Object -ExpandProperty Name`, { shell: 'powershell' });
          return winServices.trim().split('\n').filter(Boolean);
        case 'linux':
          const { stdout: linuxServices } = await execAsync(`systemctl list-units --type=service --state=running --no-pager --no-legend | awk '{print $1}'`);
          return linuxServices.trim().split('\n').filter(Boolean);
        case 'darwin':
          const { stdout: macServices } = await execAsync(`launchctl list | grep -v "^-" | awk '{print $3}' | grep -v "^$"`);
          return macServices.trim().split('\n').filter(Boolean);
        default:
          return [];
      }
    } catch {
      return [];
    }
  }

  async getOSType() {
    const platform = os.platform();
    
    switch (platform) {
      case 'win32':
        try {
          const { stdout } = await execAsync(
            '(Get-CimInstance Win32_OperatingSystem).Caption',
            { shell: 'powershell' }
          );
          return stdout.trim() || 'Windows';
        } catch {
          return 'Windows';
        }
      case 'linux':
        try {
          const osRelease = fs.readFileSync('/etc/os-release', 'utf8');
          const rawPrettyName = osRelease
            .split(/\r?\n/)
            .find(line => line.startsWith('PRETTY_NAME='))
            ?.slice('PRETTY_NAME='.length)
            .trim();
          if (!rawPrettyName) return 'Linux';

          const isDoubleQuoted = rawPrettyName.startsWith('"') && rawPrettyName.endsWith('"');
          const isSingleQuoted = rawPrettyName.startsWith("'") && rawPrettyName.endsWith("'");
          const prettyName = isDoubleQuoted || isSingleQuoted
            ? rawPrettyName.slice(1, -1)
            : rawPrettyName;
          const decodedName = isDoubleQuoted
            ? prettyName.replace(/\\(["\\$`])/g, '$1')
            : prettyName;
          return decodedName || 'Linux';
        } catch {
          return 'Linux';
        }
      case 'darwin':
        try {
          const { stdout } = await execAsync('sw_vers -productName');
          return stdout.trim() || 'macOS';
        } catch {
          return 'macOS';
        }
      default:
        return 'Other';
    }
  }

  getPrimaryNetworkInterface(interfaces) {
    for (const [name, ifaces] of Object.entries(interfaces)) {
      if (ifaces) {
        for (const iface of ifaces) {
          if (!iface.internal && iface.family === 'IPv4') {
            return iface;
          }
        }
      }
    }
    return null;
  }

  detectEnvironment() {
    const hostname = os.hostname().toLowerCase();
    
    if (hostname.includes('prod') || hostname.includes('production')) {
      return 'production';
    } else if (hostname.includes('stag') || hostname.includes('staging')) {
      return 'staging';
    } else {
      return 'development';
    }
  }

  async sendDataToServer(data) {
    this.log('Sending data to Komra server...');
    
    if (!this.apiKey) {
      throw new Error('API key not configured. Set KOMRA_API_KEY environment variable or use --apiKey option');
    }
    
    try {
      this.log(`Endpoint: ${this.apiEndpoint}`);
      
      const response = await fetch(this.apiEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`
        },
        body: JSON.stringify(data)
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${result.error || response.statusText}`);
      }

      this.log('✅ Data sent successfully to Komra server');
      this.log(`   - Endpoint ID: ${result.data?.endpoint_id}`);
      this.log(`   - Packages processed: ${result.data?.packages_processed}`);
      if (result.data?.packages_skipped > 0) {
        this.log(`   - Packages skipped: ${result.data?.packages_skipped}`);
      }
      
      return result;
    } catch (error) {
      this.log(`❌ Error sending data to server: ${error.message}`);
      throw error;
    }
  }

  async run() {
    try {
      await this.loadConfig();
      
      this.log('🚀 Komra Agent starting...');
      this.log(`   Platform: ${this.platform}`);
      this.log(`   Hostname: ${os.hostname()}`);
      this.log(`   API Endpoint: ${this.apiEndpoint}`);
      
      const data = await this.collectSystemData();
      const result = await this.sendDataToServer(data);
      
      this.log('✅ Komra Agent completed successfully');
      return result;
    } catch (error) {
      this.log(`❌ Komra Agent failed: ${error.message}`);
      process.exit(1);
    }
  }
}

// CLI Interface
if (require.main === module) {
  const args = process.argv.slice(2);
  const options = {};
  
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace('--', '');
    const value = args[i + 1];
    options[key] = value;
  }

  const agent = new KomraAgent(options);
  agent.run().catch(console.error);
}

module.exports = KomraAgent;