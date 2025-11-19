# Log Archival Service

**Status:** Inactive (Not Running)
**Type:** PM2 Service (when active)
**Purpose:** Archive old logs from VPS to Raspberry Pi backup server

## Overview

Log Archival Service automatically archives logs older than 7 days from the VPS to the Raspberry Pi SSD backup storage. Keeps recent logs on VPS for quick access, moves older logs to long-term storage.

## Features

- **7-Day Retention:** Keeps last 7 days of logs on VPS
- **Remote Archive:** Transfers older logs to Raspberry Pi SSD
- **Compression:** Gzip compression for archived logs
- **Organization:** Year/month directory structure
- **Manifest Files:** JSON manifests for archive tracking
- **Telegram Notifications:** Completion alerts
- **Graceful Failure:** Rollback on errors
- **Dry-Run Mode:** Test without actual changes

## Configuration

Edit `index.js` CONFIG object:
```javascript
const CONFIG = {
  vpsLogDir: '/var/log/desaas',
  piArchiveBaseDir: '/home/berryuno/vps-log-archives',
  piHost: 'raspberry-pi',
  retentionDays: 7,
  dryRun: false,
  notificationEndpoint: 'http://localhost:3400/notify',
  maxRetries: 3
};
```

## Archive Structure

Logs archived to Raspberry Pi:
```
/home/berryuno/vps-log-archives/
├── 2025/
│   ├── 11/
│   │   ├── app-2025-11-12.log.gz
│   │   ├── app-2025-11-13.log.gz
│   │   └── manifest-2025-11.json
│   └── 12/
└── manifest-latest.json
```

## Management

```bash
# Start service
pm2 start ecosystem.config.js

# View logs
pm2 logs log-archival-service

# Stop service
pm2 stop log-archival-service

# Dry-run mode (test)
DRY_RUN=true pm2 start index.js --name log-archival-test
```

## Current Status

Service is not currently running. Can be activated when needed for log archival automation.

## Requirements

- SSH access to Raspberry Pi (raspberry-pi hostname)
- Raspberry Pi SSD mounted at `/mnt/ssd`
- Target directory on Pi: `/home/berryuno/vps-log-archives`
- rsync installed on both VPS and Pi

## Version

1.0.0 - Initial implementation (2025-11-09)

## Documentation

- [Architecture](docs/architecture.md) - Technical design and architecture
- [Status](docs/status.md) - Changelog and version history
