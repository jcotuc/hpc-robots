const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: false
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto('https://tallerqa.hpc.com.gt/CSHP/');
  await page.locator('#FrmAcceso1_TxtUsuario').click();
  await page.locator('#FrmAcceso1_TxtUsuario').fill('jcotuc');
  await page.locator('#FrmAcceso1_TxtPassword').click();
  await page.locator('#FrmAcceso1_TxtPassword').fill('1818');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.locator('#FrmAcceso1_TxtPassword').click();
  await page.locator('#FrmAcceso1_TxtPassword').fill('0818');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.locator('#FrmAcceso1_TxtPassword').click();
  await page.locator('#FrmAcceso1_TxtPassword').fill('0808');
  await page.locator('#FrmAcceso1_TxtPassword').press('Enter');
  await page.locator('#FrmAcceso1_TxtPassword').click();
  await page.locator('#FrmAcceso1_TxtPassword').fill('1818');
  await page.locator('#FrmAcceso1_TxtPassword').press('Enter');
  await page.locator('#FrmAcceso1_TxtPassword').click();
  await page.locator('#FrmAcceso1_TxtPassword').fill('0818');
  await page.locator('#FrmAcceso1_TxtPassword').press('Enter');
  await page.locator('#FrmAcceso1_TxtPassword').click();
  await page.locator('#FrmAcceso1_TxtPassword').fill('1818');
  await page.locator('#FrmAcceso1_TxtPassword').press('Enter');
  await page.locator('#FrmAcceso1_TxtUsuario').dblclick({
    modifiers: ['ControlOrMeta']
  });
  await page.locator('#FrmAcceso1_TxtUsuario').fill('Nreynoso');
  await page.locator('#FrmAcceso1_TxtPassword').click({
    modifiers: ['ControlOrMeta']
  });
  await page.locator('#FrmAcceso1_TxtPassword').fill('123+');
  await page.getByRole('button', { name: 'Submit' }).click();
  await page.locator('#FrmAcceso1_TxtUsuario').dblclick();
  await page.locator('#FrmAcceso1_TxtUsuario').press('ControlOrMeta+c');
  await page.locator('#FrmAcceso1_TxtUsuario').fill('Nreynoso');
  await page.locator('#FrmAcceso1_TxtUsuario').dblclick();
  await page.locator('#FrmAcceso1_TxtUsuario').fill('ngudiel');
  await page.locator('#FrmAcceso1_TxtPassword').click();
  await page.locator('#FrmAcceso1_TxtPassword').click({
    modifiers: ['ControlOrMeta']
  });
  await page.locator('#FrmAcceso1_TxtPassword').fill('8401');
  await page.locator('#FrmAcceso1_TxtPassword').press('Enter');
  await page.locator('body').press('Enter');
  await page.close();

  // ---------------------
  await context.close();
  await browser.close();
})();