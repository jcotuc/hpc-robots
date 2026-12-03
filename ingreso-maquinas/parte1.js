const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: false
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('https://taller.hpc.com.gt/CSHP/');
  await page.locator('#FrmAcceso1_TxtUsuario').click();
  await page.locator('#FrmAcceso1_TxtUsuario').fill('jcoutc');
  await page.locator('#FrmAcceso1_TxtUsuario').press('Tab');
  await page.locator('#FrmAcceso1_TxtUsuario').dblclick();
  await page.locator('#FrmAcceso1_TxtUsuario').fill('jcotuc');
  await page.locator('#FrmAcceso1_TxtUsuario').press('Tab');
  await page.locator('#FrmAcceso1_TxtPassword').fill('1818');
  await page.locator('#FrmAcceso1_TxtPassword').press('Enter');
  await page.getByRole('link', { name: ' Operaciones Taller' }).click();
  await page.getByRole('link', { name: ' Llamadas de Servicio' }).click();
  await page.locator('#FrmLLamadasServ_TxtFLlamada').click();
  await page.locator('#FrmLLamadasServ_TxtFLlamada').press('Tab');
  await page.locator('#FrmLLamadasServ_TxtFLlamada').click();
  await page.locator('#FrmLLamadasServ_TxtFLlamada').click();
  await page.locator('#FrmLLamadasServ_TxtFLlamada').click();
  await page.locator('#FrmLLamadasServ_TxtFLlamada').fill('1668764');
  await page.locator('#FrmLLamadasServ_CmdBuscar').click();
  await page.getByRole('link', { name: 'LLS21-' }).click();
  await page.locator('#FrmLLamadasServ_CmdImprimir').click();
  await page.locator('iframe').contentFrame().locator('iframe[name="843E91D5D2FD6E93322C725EE3CDA178"]').contentFrame().getByRole('button', { name: 'Imprimir' }).click();

  // ---------------------
  await context.close();
  await browser.close();
})();