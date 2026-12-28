import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import { changeInstall, updatePolicy, rollback, suspendInstall } from '../services/windowsUpdates';
import { scanProfileBackups, type VerifiedMove, planProfileMove, requestProfileMove } from '../utils/profileLocation';

export function registerProfileSettings(base: string, getWindow: () => BrowserWindow) {
  let busy = false;
  ipcMain.handle('profile:maintenance', async (event, action: unknown) => {
    const host = getWindow();
    if (!host || event.sender !== host.webContents || event.senderFrame !== host.webContents.mainFrame)
      throw Error('Invalid window');
    if (action === 'status') return updatePolicy();
    if (busy) throw Error('Already in progress');
    busy = true;
    try {
      if (typeof action === 'boolean') return changeInstall(action);
      if (action === 'rollback') await rollback(host);
      else if (action === 'cleanup') {
        const zh = app.getLocale().startsWith('zh');
        const moves = await scanProfileBackups(base, app.getPath('userData'));
        if (!moves.some((m) => m.bytes))
          await dialog.showMessageBox(host, {
            type: 'info',
            message: zh ? '没有可安全清理的旧数据' : 'No old data can be safely removed',
            detail: moves.length
              ? zh
                ? '旧文件与新位置不一致或无法校验，已保留。'
                : 'Different or unverifiable files were kept.'
              : zh
                ? '当前没有检测到迁移备份。'
                : 'No migration backups found.',
          });
        for (const move of moves) if (move.bytes && !host.isDestroyed()) await offerProfileCleanup(host, move, true);
      } else throw Error('Invalid action');
      return updatePolicy();
    } finally {
      busy = false;
    }
  });
  ipcMain.handle('profile:location', async (event, choose: boolean) => {
    const host = getWindow();
    if (!host || event.sender !== host.webContents || event.senderFrame !== host.webContents.mainFrame)
      throw Error('Invalid window');
    const current = app.getPath('userData');
    if (!choose || busy) return current;
    const zh = app.getLocale().startsWith('zh');
    const pick = await dialog.showOpenDialog(host, {
      properties: ['openDirectory', 'createDirectory'],
      title: zh ? '选择存储位置，将自动创建独立文件夹' : 'Select a location for the new One Work folder',
    });
    if (pick.canceled || !pick.filePaths[0]) return current;
    try {
      const target = planProfileMove(base, pick.filePaths[0]);
      const confirm = await dialog.showMessageBox(host, {
        type: 'question',
        defaultId: 1,
        cancelId: 1,
        buttons: zh ? ['迁移并退出', '取消'] : ['Move and quit', 'Cancel'],
        message: zh ? '将 One Work 迁移到新位置？' : 'Move One Work to a new location?',
        checkboxLabel: zh ? '保留单独设置的工作和日志路径' : 'Keep custom workspace and log paths',
        checkboxChecked: false,
        detail:
          current +
          '\n→ ' +
          target +
          '\n\n' +
          (zh
            ? '新会话文件会保存到新位置的 Workspace，日志保存到 logs。已有外部项目留在原处。请先保存工作。下次启动将复制并校验应用数据，校验和启动成功后可选择清理旧数据。'
            : 'New work goes to Workspace and logs to logs. Existing external projects stay in place. Save your work first. Data will be copied and verified on next launch. After successful startup you can choose to clean up the old data.'),
      });
      if (confirm.response !== 0) return current;
      requestProfileMove(base, target, !confirm.checkboxChecked);
      suspendInstall();
      if (app.isPackaged) app.relaunch();
      app.quit();
    } catch (error) {
      await dialog.showMessageBox(host, {
        type: 'error',
        message: zh
          ? '请选择其他位置，目标目录必须不存在且可写。'
          : 'Choose a writable location without an existing profile.',
        detail: String(error),
      });
    }
    return current;
  });
}

function size(bytes: number) {
  return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
}

export async function offerProfileCleanup(host: BrowserWindow, move: VerifiedMove, manual = false) {
  const zh = app.getLocale().startsWith('zh');
  const { response } = await dialog.showMessageBox(host, {
    type: 'question',
    title: 'One Work',
    defaultId: 0,
    cancelId: 0,
    buttons: zh ? ['保留旧数据', '清理旧数据'] : ['Keep old data', 'Clean up old data'],
    message: manual
      ? zh
        ? '清理已核对的旧数据？'
        : 'Remove verified old data?'
      : zh
        ? '迁移校验成功，是否清理旧数据？'
        : 'Migration verified. Clean up old data?',
    detail:
      (move.retained ? (zh ? '部分文件无法核对，将保留。\n' : 'Unverified items will be kept.\n') : '') +
      (zh
        ? '新位置  ' +
          move.target +
          '\n旧位置  ' +
          move.source +
          '\n\n预计可清理 ' +
          size(move.bytes) +
          '。将永久删除旧位置已校验的数据库、应用运行数据、浏览器资料、更新包、缓存和日志。保留启动定位文件、config、Workspace 和外部项目。清理后旧目录无法作为完整备份恢复。'
        : 'New location  ' +
          move.target +
          '\nOld location  ' +
          move.source +
          '\n\nAbout ' +
          size(move.bytes) +
          ' of verified old databases, runtime data, browser profiles, updates, caches and logs will be permanently removed. Startup settings, config, Workspace and external projects stay. The old folder will no longer be a full backup.'),
  });
  if (response !== 1 || host.isDestroyed()) return;
  let result;
  try {
    result = await move.clean();
  } catch (error) {
    console.warn('[profile] cleanup stopped', error);
  }
  if (host.isDestroyed()) return;
  await dialog.showMessageBox(host, {
    type: !result || result.skipped ? 'warning' : 'info',
    message: result
      ? zh
        ? '已清理 ' + size(result.bytes) + ' 的旧数据'
        : 'Removed ' + size(result.bytes) + ' of old data'
      : zh
        ? '无法确认数据安全，已停止清理。'
        : 'Cleanup stopped because verification failed.',
    detail:
      (result?.skipped ? (zh ? '部分文件已变化或被占用，已跳过。\n' : 'Changed or locked items were skipped.\n') : '') +
      move.source,
  });
}
