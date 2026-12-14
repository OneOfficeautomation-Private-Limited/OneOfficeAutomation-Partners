// The parts of the partners portal. Every feature module lives in its own folder with its own switch (lib/switches.mjs).
import { adminModule } from '@ooa-portals/portal-core/modules/admin.mjs';
import { createSsoModule } from '@ooa-portals/portal-core/modules/sso.mjs';
import { accessModule } from '@ooa-portals/portal-core/modules/access.mjs';
import { applySwitches } from '../lib/switches.mjs';
import { partnerContextModule } from '../lib/people.mjs';
import { accountsModule } from './accounts/index.mjs';
import { homeModule } from './home/index.mjs';
import { orgsModule } from './orgs/index.mjs';
import { teamModule } from './team/index.mjs';
import { onboardingModule } from './onboarding/index.mjs';
import { dealsModule } from './deals/index.mjs';
import { customersModule } from './customers/index.mjs';
import { levelsModule } from './levels/index.mjs';
import { incentivesModule } from './incentives/index.mjs';
import { enablementModule } from './enablement/index.mjs';
import { libraryModule } from './library/index.mjs';
import { newsModule } from './news/index.mjs';
import { complianceModule } from './compliance/index.mjs';
import { reportsModule } from './reports/index.mjs';
import { integrationsModule } from './integrations/index.mjs';
import { certsModule } from './certs/index.mjs';
import { demoModule } from './demo/index.mjs';
import { renewalsModule } from './renewals/index.mjs';
import { leadsModule } from './leads/index.mjs';
import { fundsModule } from './funds/index.mjs';
import { scorecardModule } from './scorecard/index.mjs';
import { finderModule } from './finder/index.mjs';
import { ticketsModule } from './tickets/index.mjs';

// Single sign-on first: when it is on, its routes answer /signin and the password pages before accounts does.
// A person made by their first sign-in is announced (person.created); the team module links them to their invitation.
const ssoModule = {
  ...createSsoModule({ status: 'active', audience: 'member', roles: ['member'], onNewPerson: (S, user) => S.events.emit('person.created', { user }) }),
  core: true,
};
const adminCore = { ...adminModule, core: true };

/** Every module, in order. Feature modules are added here (each in src/modules/<name>/). */
export const allModules = [
  ssoModule, partnerContextModule, accountsModule, homeModule,
  orgsModule, teamModule, onboardingModule, dealsModule, customersModule,
  enablementModule, levelsModule, incentivesModule, libraryModule, newsModule, complianceModule, reportsModule,
  integrationsModule,
  certsModule, demoModule, renewalsModule, leadsModule, fundsModule, scorecardModule, finderModule, ticketsModule,
  adminCore, accessModule,
];

/** The modules switched on in this environment. */
export const modulesFor = (env = {}, log = console) => applySwitches(allModules, env, log);
