import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import { planProfileMove, requestProfileMove } from '../utils/profileLocation';

export function registerProfileSettings(base: string, getWindow: () => BrowserWindow) {
  ipcMain.handle('profile:location', async (event, choose: boolean) => {
    const host = getWindow();
    if (!host || event.sender !== host.webContents || event.senderFrame !== host.webContents.mainFrame)
      throw Error('Invalid window');
    const current = app.getPath('userData');
    if (!choose) return current;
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
            ? '新会话文件会保存到新位置的 Workspace，日志保存到 logs。已有外部项目留在原处。请先保存工作。下次启动将复制并校验应用数据，原目录保留备份，仍占用空间。'
            : 'New work goes to Workspace and logs to logs. Existing external projects stay in place. Save your work first. Data will be copied and verified on next launch. The original backup still uses space.'),
      });
      if (confirm.response !== 0) return current;
      requestProfileMove(base, target, !confirm.checkboxChecked);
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
