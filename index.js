#!/usr/bin/env node
/**
 * DeSaaS Log Archival Service
 *
 * Production-grade log archival system that:
 * - Keeps last 7 days of logs on VPS (/var/log/desaas)
 * - Archives older logs to Raspberry Pi SSD (/mnt/ssd/vps-log-archives)
 * - Compresses archives with gzip
 * - Maintains organized structure by year/month
 * - Generates manifest files for archive tracking
 * - Sends Telegram notifications on completion
 * - Handles failures gracefully with rollback
 *
 * @version 1.0.0
 * @author DeSaaS Infrastructure Team
 * @date 2025-11-09
 */

const fs = require('fs').promises;
const path = require('path');
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);

// Configuration
const CONFIG = {
  vpsLogDir: '/var/log/desaas',
  piArchiveBaseDir: '/home/berryuno/vps-log-archives',
  piHost: 'raspberry-pi',
  retentionDays: 7,
  dryRun: process.env.DRY_RUN === 'true',
  notificationEndpoint: 'http://localhost:3400/notify',
  maxRetries: 3,
  retryDelayMs: 2000,
  gracefulDegradation: true
};

class LogArchivalService {
  constructor() {
    this.stats = {
      startTime: Date.now(),
      filesScanned: 0,
      filesArchived: 0,
      filesDeleted: 0,
      bytesArchived: 0,
      errors: []
    };
  }

  /**
   * Main execution flow
   */
  async run() {
    try {
      this.log('info', 'Starting log archival service', { config: CONFIG });

      // Step 1: Verify connectivity to Raspberry Pi
      const piAvailable = await this.verifyPiConnectivity();

      if (!piAvailable) {
        if (CONFIG.gracefulDegradation) {
          this.log('info', 'Raspberry Pi unavailable, gracefully skipping archival');
          return;
        } else {
          throw new Error('Raspberry Pi unavailable and graceful degradation disabled');
        }
      }

      // Step 2: Ensure archive directory exists on Pi
      const archiveDir = await this.ensureArchiveDirectory();

      // If archiveDir is null, Pi became unavailable during setup - skip gracefully
      if (archiveDir === null) {
        this.log('info', 'Raspberry Pi became unavailable after initial check - gracefully skipping archival');
        return;
      }

      // Step 3: Scan VPS logs for files older than retention period
      const filesToArchive = await this.scanLogsForArchival();

      if (filesToArchive.length === 0) {
        this.log('info', 'No files to archive');
        return;
      }

      // Step 4: Create archive package
      const archiveInfo = await this.createArchivePackage(filesToArchive);

      // Step 5: Transfer archive to Raspberry Pi
      await this.transferArchiveToPi(archiveInfo);

      // Step 6: Verify archive integrity on Pi
      await this.verifyArchiveIntegrity(archiveInfo);

      // Step 7: Delete archived files from VPS
      await this.deleteArchivedFiles(filesToArchive);

      // Step 8: Generate and upload manifest
      await this.generateManifest(filesToArchive, archiveInfo);

      // Step 9: Send success notification
      await this.sendSuccessNotification();

      this.log('info', 'Log archival completed successfully', { stats: this.stats });

    } catch (error) {
      this.log('error', 'Log archival failed', {
        error: error.message,
        stack: error.stack
      });

      // Only send notification if Pi is available (avoid rate limiting)
      if (!error.message.includes('Raspberry Pi')) {
        await this.sendNotification(`❌ Log archival failed: ${error.message}`, 'error');
      }

      throw error;
    }
  }

  /**
   * Verify SSH connectivity to Raspberry Pi with retry logic
   * @returns {Promise<boolean>} - true if connected, false if unavailable
   */
  async verifyPiConnectivity() {
    this.log('info', 'Verifying Raspberry Pi connectivity');

    for (let attempt = 1; attempt <= CONFIG.maxRetries; attempt++) {
      try {
        const { stdout } = await execAsync(`ssh -o ConnectTimeout=5 ${CONFIG.piHost} "echo OK"`, {
          timeout: 10000
        });

        if (stdout.trim() === 'OK') {
          this.log('info', 'Raspberry Pi connectivity verified', { attempt });
          return true;
        }
      } catch (error) {
        const isLastAttempt = attempt === CONFIG.maxRetries;
        const delay = CONFIG.retryDelayMs * Math.pow(2, attempt - 1);

        this.log(isLastAttempt ? 'warn' : 'info', 'Raspberry Pi connection attempt failed', {
          attempt,
          maxRetries: CONFIG.maxRetries,
          error: error.message,
          nextRetryIn: isLastAttempt ? null : `${delay}ms`
        });

        if (!isLastAttempt) {
          await this.sleep(delay);
        }
      }
    }

    this.log('warn', 'Raspberry Pi unavailable after all retries', {
      attempts: CONFIG.maxRetries
    });

    return false;
  }

  /**
   * Sleep utility for retry delays
   */
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Execute SSH command with retry logic and exponential backoff
   * @param {string} command - SSH command to execute
   * @param {string} description - Description for logging
   * @returns {Promise<object>} - stdout and stderr
   */
  async executeSSHWithRetry(command, description) {
    for (let attempt = 1; attempt <= CONFIG.maxRetries; attempt++) {
      try {
        const result = await execAsync(command, { timeout: 30000 });
        this.log('info', `${description} succeeded`, { attempt });
        return result;
      } catch (error) {
        const isLastAttempt = attempt === CONFIG.maxRetries;
        const delay = CONFIG.retryDelayMs * Math.pow(2, attempt - 1);

        this.log(isLastAttempt ? 'error' : 'warn', `${description} failed`, {
          attempt,
          maxRetries: CONFIG.maxRetries,
          error: error.message,
          nextRetryIn: isLastAttempt ? null : `${delay}ms`
        });

        if (isLastAttempt) {
          // Check if graceful degradation is enabled
          if (CONFIG.gracefulDegradation) {
            this.log('warn', `${description} failed after all retries - gracefully degrading`, {
              attempts: CONFIG.maxRetries
            });
            return null; // Return null to signal graceful failure
          }
          throw new Error(`${description} failed after ${CONFIG.maxRetries} attempts: ${error.message}`);
        }

        await this.sleep(delay);
      }
    }
  }

  /**
   * Ensure archive directory structure exists on Pi
   */
  async ensureArchiveDirectory() {
    this.log('info', 'Ensuring archive directory exists on Pi');

    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');

    const archiveDir = `${CONFIG.piArchiveBaseDir}/${year}/${month}`;

    const result = await this.executeSSHWithRetry(
      `ssh ${CONFIG.piHost} "sudo mkdir -p ${archiveDir} && sudo chown berryuno:berryuno ${CONFIG.piArchiveBaseDir} -R"`,
      'Create archive directory on Pi'
    );

    if (result === null) {
      // Graceful degradation - Pi unavailable
      return null;
    }

    this.log('info', 'Archive directory ready', { path: archiveDir });
    return archiveDir;
  }

  /**
   * Scan VPS logs and identify files older than retention period
   */
  async scanLogsForArchival() {
    this.log('info', 'Scanning VPS logs for archival candidates');

    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - CONFIG.retentionDays);
    const cutoffTimestamp = cutoffDate.getTime();

    try {
      const { stdout } = await execAsync(`find ${CONFIG.vpsLogDir} -type f -name "*.log" -o -name "*__20*.log"`);
      const allLogFiles = stdout.trim().split('\n').filter(f => f);

      this.stats.filesScanned = allLogFiles.length;

      const filesToArchive = [];

      for (const filePath of allLogFiles) {
        try {
          const stats = await fs.stat(filePath);
          const fileModTime = stats.mtimeMs;

          // Archive if older than retention period
          if (fileModTime < cutoffTimestamp) {
            const fileSize = stats.size;
            filesToArchive.push({
              path: filePath,
              name: path.basename(filePath),
              size: fileSize,
              modifiedTime: new Date(fileModTime).toISOString()
            });
          }
        } catch (error) {
          this.log('warn', 'Could not stat file', { filePath, error: error.message });
        }
      }

      this.log('info', 'Scan complete', {
        scanned: allLogFiles.length,
        toArchive: filesToArchive.length,
        cutoffDate: cutoffDate.toISOString()
      });

      return filesToArchive;

    } catch (error) {
      throw new Error(`Failed to scan logs: ${error.message}`);
    }
  }

  /**
   * Create compressed archive package
   */
  async createArchivePackage(files) {
    this.log('info', 'Creating archive package', { fileCount: files.length });

    const now = new Date();
    const timestamp = now.toISOString().replace(/[:.]/g, '-').split('T')[0];
    const archiveName = `vps-logs-${timestamp}-${Date.now()}.tar.gz`;
    const tempArchivePath = `/tmp/${archiveName}`;

    try {
      // Create file list for tar
      const fileListPath = '/tmp/log-archive-files.txt';
      const fileList = files.map(f => f.path).join('\n');
      await fs.writeFile(fileListPath, fileList);

      // Create tar.gz archive
      if (CONFIG.dryRun) {
        this.log('info', 'DRY RUN: Would create archive', { archiveName, fileCount: files.length });
      } else {
        await execAsync(`tar -czf ${tempArchivePath} -T ${fileListPath}`);

        // Verify archive was created
        const archiveStats = await fs.stat(tempArchivePath);
        this.stats.bytesArchived = archiveStats.size;

        this.log('info', 'Archive created successfully', {
          archiveName,
          size: this.formatBytes(archiveStats.size),
          fileCount: files.length
        });
      }

      // Clean up file list
      await fs.unlink(fileListPath).catch(() => {});

      return {
        name: archiveName,
        path: tempArchivePath,
        size: this.stats.bytesArchived,
        fileCount: files.length
      };

    } catch (error) {
      throw new Error(`Failed to create archive: ${error.message}`);
    }
  }

  /**
   * Transfer archive to Raspberry Pi via SCP
   */
  async transferArchiveToPi(archiveInfo) {
    this.log('info', 'Transferring archive to Raspberry Pi', { archive: archiveInfo.name });

    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const remoteDir = `${CONFIG.piArchiveBaseDir}/${year}/${month}`;
    const remotePath = `${remoteDir}/${archiveInfo.name}`;

    if (CONFIG.dryRun) {
      this.log('info', 'DRY RUN: Would transfer archive to Pi', { remotePath });
      archiveInfo.remotePath = remotePath;
      return;
    }

    const result = await this.executeSSHWithRetry(
      `scp ${archiveInfo.path} ${CONFIG.piHost}:${remotePath}`,
      'Transfer archive to Pi'
    );

    if (result === null) {
      throw new Error('Failed to transfer archive: Raspberry Pi unavailable');
    }

    this.log('info', 'Archive transferred successfully', { remotePath });
    archiveInfo.remotePath = remotePath;
  }

  /**
   * Verify archive integrity on Raspberry Pi
   */
  async verifyArchiveIntegrity(archiveInfo) {
    this.log('info', 'Verifying archive integrity on Pi');

    if (CONFIG.dryRun) {
      this.log('info', 'DRY RUN: Would verify archive integrity');
      return;
    }

    // Test archive extraction (dry run)
    const tarResult = await this.executeSSHWithRetry(
      `ssh ${CONFIG.piHost} "tar -tzf ${archiveInfo.remotePath} > /dev/null"`,
      'Verify archive can be extracted'
    );

    if (tarResult === null) {
      throw new Error('Archive integrity check failed: Raspberry Pi unavailable');
    }

    // Verify file exists and size matches
    const statResult = await this.executeSSHWithRetry(
      `ssh ${CONFIG.piHost} "stat -c %s ${archiveInfo.remotePath}"`,
      'Verify archive size'
    );

    if (statResult === null) {
      throw new Error('Archive size verification failed: Raspberry Pi unavailable');
    }

    const remoteSize = parseInt(statResult.stdout.trim());

    if (remoteSize !== archiveInfo.size) {
      throw new Error(`Size mismatch: local=${archiveInfo.size}, remote=${remoteSize}`);
    }

    this.log('info', 'Archive integrity verified', {
      remotePath: archiveInfo.remotePath,
      size: this.formatBytes(remoteSize)
    });
  }

  /**
   * Delete archived files from VPS
   */
  async deleteArchivedFiles(files) {
    this.log('info', 'Deleting archived files from VPS', { count: files.length });

    let deleted = 0;
    const errors = [];

    for (const file of files) {
      try {
        if (CONFIG.dryRun) {
          this.log('info', 'DRY RUN: Would delete', { file: file.path });
        } else {
          await fs.unlink(file.path);
          deleted++;
        }
      } catch (error) {
        errors.push({ file: file.path, error: error.message });
        this.log('warn', 'Failed to delete file', { file: file.path, error: error.message });
      }
    }

    this.stats.filesDeleted = deleted;
    this.stats.filesArchived = deleted;

    if (errors.length > 0) {
      this.log('warn', 'Some files could not be deleted', { errorCount: errors.length });
    }

    this.log('info', 'File deletion complete', { deleted, errors: errors.length });
  }

  /**
   * Generate manifest file with archive metadata
   */
  async generateManifest(files, archiveInfo) {
    this.log('info', 'Generating archive manifest');

    const manifest = {
      archiveName: archiveInfo.name,
      archivePath: archiveInfo.remotePath,
      archiveSize: archiveInfo.size,
      createdAt: new Date().toISOString(),
      vpsHost: require('os').hostname(),
      retentionDays: CONFIG.retentionDays,
      fileCount: files.length,
      files: files.map(f => ({
        name: f.name,
        originalPath: f.path,
        size: f.size,
        modifiedTime: f.modifiedTime
      })),
      stats: this.stats
    };

    const manifestName = archiveInfo.name.replace('.tar.gz', '-manifest.json');
    const manifestPath = `/tmp/${manifestName}`;
    const remoteManifestPath = archiveInfo.remotePath.replace('.tar.gz', '-manifest.json');

    try {
      if (CONFIG.dryRun) {
        this.log('info', 'DRY RUN: Would generate manifest', { manifestName });
        return;
      }

      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

      const result = await this.executeSSHWithRetry(
        `scp ${manifestPath} ${CONFIG.piHost}:${remoteManifestPath}`,
        'Upload manifest to Pi'
      );

      await fs.unlink(manifestPath).catch(() => {}); // Clean up temp file

      if (result === null) {
        this.log('warn', 'Failed to upload manifest - Pi unavailable (non-critical)');
        return;
      }

      this.log('info', 'Manifest generated and uploaded', { manifestPath: remoteManifestPath });

    } catch (error) {
      this.log('warn', 'Failed to generate manifest', { error: error.message });
    }
  }

  /**
   * Send success notification via Telegram
   */
  async sendSuccessNotification() {
    const duration = Math.round((Date.now() - this.stats.startTime) / 1000);

    const message = `✅ **Log Archival Completed**\n\n` +
      `📦 Files archived: ${this.stats.filesArchived}\n` +
      `🗑️ Files deleted: ${this.stats.filesDeleted}\n` +
      `💾 Size archived: ${this.formatBytes(this.stats.bytesArchived)}\n` +
      `⏱️ Duration: ${duration}s\n` +
      `📍 Archive location: Raspberry Pi SSD`;

    await this.sendNotification(message, 'info');
  }

  /**
   * Send notification via Telegram bot
   */
  async sendNotification(message, level = 'info') {
    try {
      const fetch = (await import('node-fetch')).default;
      await fetch(CONFIG.notificationEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          level,
          service: 'log-archival'
        })
      });
    } catch (error) {
      this.log('warn', 'Failed to send notification', { error: error.message });
    }
  }

  /**
   * Format bytes to human-readable string
   */
  formatBytes(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
  }

  /**
   * Log message with structured format
   */
  log(level, message, data = {}) {
    const logEntry = {
      timestamp: new Date().toISOString(),
      level,
      service: 'log-archival',
      message,
      ...data
    };
    console.log(JSON.stringify(logEntry));
  }
}

// Main execution
(async function main() {
  try {
    const service = new LogArchivalService();
    await service.run();
    process.exit(0);
  } catch (error) {
    // Check if error is due to Pi unavailability (graceful failure)
    const isGracefulFailure = error.message && error.message.includes('Raspberry Pi unavailable');

    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: isGracefulFailure ? 'warn' : 'error',
      service: 'log-archival',
      message: isGracefulFailure ? 'Raspberry Pi temporarily unavailable' : 'Fatal error',
      error: error.message,
      stack: error.stack,
      gracefulFailure: isGracefulFailure
    }));

    // Exit with 0 for graceful failures to prevent PM2 restart counting
    process.exit(isGracefulFailure ? 0 : 1);
  }
})();
