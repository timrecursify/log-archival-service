# Log Archival Service Architecture

**Last Updated:** 2025-11-19

## TL;DR (60 seconds)
Node.js service that archives logs older than 7 days from VPS (/var/log/desaas) to Raspberry Pi SSD (/home/berryuno/vps-log-archives). Compresses with gzip, organizes by year/month, generates JSON manifests, sends Telegram notifications. Designed for PM2 execution (currently inactive). Includes dry-run mode, retry logic, graceful degradation.

## Overview

Log Archival Service manages the lifecycle of application logs by automatically archiving older logs to offsite backup storage (Raspberry Pi) while keeping recent logs on the VPS for quick access.

## System Architecture

### Design
- **Type:** One-shot execution service (can run via PM2 or cron)
- **Language:** Node.js
- **Execution Model:** Run periodically (suggested: daily or weekly)
- **Status:** Currently not scheduled/running
- **RAM Usage:** Minimal (<50MB during execution)

### Data Flow
```
VPS: /var/log/desaas (logs > 7 days old)
    ↓
Scan and identify old logs
    ↓
Compress with gzip
    ↓
rsync to Raspberry Pi
    ↓
Raspberry Pi: /home/berryuno/vps-log-archives/{year}/{month}/
    ↓
Generate manifest.json (archive index)
    ↓
Delete from VPS (after successful transfer)
    ↓
Send Telegram notification (success/failure)
```

## Components

### Core Functionality

#### Scanning
- Scans `/var/log/desaas` for log files
- Identifies files older than 7 days (retention period)
- Calculates file sizes and checksums

#### Compression
- Gzip compression for space savings
- Maintains original filename + .gz extension
- Compresses before transfer to reduce bandwidth

#### Transfer
- rsync over SSH to Raspberry Pi
- Target: `/home/berryuno/vps-log-archives/`
- Organized by year/month directories
- Retry logic (max 3 attempts)

#### Manifest Generation
- JSON files tracking archived logs
- Monthly manifest: `manifest-2025-11.json`
- Latest manifest: `manifest-latest.json`
- Includes: filename, size, date, checksum

#### Cleanup
- Deletes VPS logs after successful transfer
- Rollback on failure (keeps original files)
- Graceful degradation if Pi is unavailable

## Dependencies

### External Services
- **Raspberry Pi:** Backup storage server
- **Telegram Bot:** Notification endpoint (http://localhost:3400)

### System Requirements
- SSH access to Raspberry Pi (key-based auth)
- rsync installed (both VPS and Pi)
- gzip installed
- Node.js runtime

### Node.js Libraries
- Standard library only (fs, path, child_process)
- No npm dependencies (lightweight)

## Configuration

### CONFIG Object
| Setting | Value | Description |
|---------|-------|-------------|
| vpsLogDir | /var/log/desaas | VPS log directory |
| piArchiveBaseDir | /home/berryuno/vps-log-archives | Pi archive location |
| piHost | raspberry-pi | SSH hostname for Pi |
| retentionDays | 7 | Days to keep logs on VPS |
| dryRun | false | Test mode (no actual changes) |
| notificationEndpoint | http://localhost:3400/notify | Telegram bot |
| maxRetries | 3 | Transfer retry attempts |
| retryDelayMs | 2000 | Delay between retries |
| gracefulDegradation | true | Continue if Pi unavailable |

## Operations

### Execution Modes

#### Manual Execution
```bash
node index.js
```

#### PM2 Managed
```bash
pm2 start ecosystem.config.js
```

#### Cron/Timer Scheduled
```bash
# Add to crontab (weekly)
0 2 * * 0 cd /home/newadmin/services/log-archival-service && node index.js
```

#### Dry-Run Mode
```bash
DRY_RUN=true node index.js
```

### Current Status

Service code is complete but not currently scheduled or running. Can be activated when log archival automation is needed.

## Security

- SSH key-based authentication to Raspberry Pi
- No credentials in code (SSH keys used)
- Structured logging (no sensitive data)
- Safe operations (read logs, transfer, delete after confirm)

## Performance

### Resource Usage
- RAM: <50MB during execution
- CPU: Spikes during compression/transfer
- Network: Depends on log volume (typically <100MB)
- Execution time: 1-5 minutes typical

### Optimization
- Compression reduces transfer size by ~70-90%
- rsync only transfers changed files
- Manifest generation is lightweight

## Future Improvements

- Add systemd timer scheduling
- Add log rotation policy configuration
- Add support for multiple log directories
- Add archive verification (checksum validation)
- Add archive retention policy (delete very old archives)
- Add compression level configuration
- Add parallel transfers for speed
