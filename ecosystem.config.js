/**
 * PM2 Ecosystem Configuration for Log Archival Service
 *
 * Runs daily at 2:00 AM to archive logs older than 7 days
 */

module.exports = {
  apps: [{
    name: 'log-archival-service',
    script: './index.js',
    cwd: '/home/newadmin/services/log-archival-service',
    instances: 1,
    exec_mode: 'fork',
    autorestart: false,  // Disabled - use cron_restart only (this is a scheduled job, not long-lived service)
    watch: false,
    max_memory_restart: '200M',
    cron_restart: '0 2 * * *',  // Run at 2:00 AM daily
    env: {
      NODE_ENV: 'production',
      DRY_RUN: 'false'
    },
    error_file: '/var/log/desaas/log-archival-error.log',
    out_file: '/var/log/desaas/log-archival-out.log',
    merge_logs: true,
    time: true,
    kill_timeout: 30000,
    wait_ready: false,
    listen_timeout: 10000
  }]
};
