// The front page: a tile for every part the person may open (each module adds its own with `tiles(ctx)`).
import { html } from '@ooa-portals/portal-core/html.mjs';
import { render, collect } from '@ooa-portals/portal-core/app.mjs';
import { heroSlim, tile, emptyState } from '@ooa-portals/portal-core/ui.mjs';
import { has } from '@ooa-portals/portal-core/rbac.mjs';

export const homeModule = {
  id: 'home',
  name: 'Front page',
  core: true,
  routes(r) {
    r.get('/', async (req, res) => {
      const ctx = req.ctx;
      if (!ctx.user) return res.redirect(303, '/signin');
      const tiles = (await collect(ctx, 'tiles')).filter((t) => !t.perm || [].concat(t.perm).some((p) => has(ctx.user, p)));
      render(ctx, {
        title: 'Partners', wide: true,
        hero: heroSlim({ title: 'The partner portal', lead: 'For ONEOFFICEAUTOMATION partners and the partner team: companies, people, deals, levels and resources.' }),
        body: tiles.length ? html`<section class="tile-group"><div class="cols">${tiles.map((t) => tile(t))}</div></section>` : emptyState('Nothing to show yet. An administrator gives you a role.'),
      });
    });
  },
};
