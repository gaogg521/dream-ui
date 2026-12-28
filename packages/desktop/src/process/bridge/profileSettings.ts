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
      title: zh ? '选择数据目录的上级文件夹' : 'Select a parent folder for One Work data',
    });
    if (pick.canceled || !pick.filePaths[0]) return current;
    try {
      const target = planProfileMove(base, pick.filePaths[0]);
      const confirm = await dialog.showMessageBox(host, {
        type: 'question',
        defaultId: 1,
        cancelId: 1,
        buttons: zh ? ['迁移并退出', '取消'] : ['Move and quit', 'Cancel'],
        message: zh ? '退出并在下次启动时迁移数据？' : 'Quit and move data on next launch?',
        detail:
          current +
          '\n→ ' +
          target +
          '\n\n' +
          (zh
            ? '请先保存工作。下次启动将复制并校验数据库、会话、浏览器登录资料和设置，可能需要几分钟。原目录将保留作备份，仍占用空间。请选择受信任的本地磁盘。'
            : 'Save your work first. Copying and verifying the database, sessions, browser profile and preferences can take several minutes. The original remains as a backup and still uses space. Choose a trusted local drive.'),
      });
      if (confirm.response !== 0) return current;
      requestProfileMove(base, target);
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
