// The front page: a tile for every part the person may open (each module adds its own with `tiles(ctx)`). A signed-in
// person who is neither on the partner team nor in a partner company sees the "no partner company yet" page.
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, collect } from '@ooa-portals/portal-core/app.mjs';
import { heroSlim, tile, emptyState } from '@ooa-portals/portal-core/ui.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';
import { loadPartner, isStaff, noCompanyPage } from '../../lib/people.mjs';

export const homeModule = {
  id: 'home',
  name: 'Front page',
  core: true,
  routes(r) {
    r.get('/', async (req, res) => {
      const ctx = req.ctx;
      if (!ctx.user) return res.redirect(303, '/signin');
      if (ctx.user.status !== 'active') return res.redirect(303, '/waiting');
      const partner = await loadPartner(ctx);
      if (!partner && !isStaff(ctx.user) && !has(ctx.user, 'admin.settings')) return noCompanyPage(ctx, 200);
      const tiles = (await collect(ctx, 'tiles')).filter((t) => !t.perm || [].concat(t.perm).some((p) => has(ctx.user, p)));
      render(ctx, {
        title: 'Partners', wide: true,
        hero: heroSlim({ title: partner ? partner.company.name : 'The partner portal', lead: partner ? 'Your partner portal: deals, customers, team and resources.' : 'For ONEOFFICEAUTOMATION partners and the partner team: companies, people, deals, levels and resources.' }),
        body: tiles.length ? html`<section class="tile-group"><div class="cols">${tiles.map((t) => tile(t))}</div></section>` : emptyState('Nothing to show yet. An administrator gives you a role.'),
      });
    });
  },
};
