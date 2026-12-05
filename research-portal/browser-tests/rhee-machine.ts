// Rhee's machine record as the server shows it, built from the stored-routes fixture like any machine.
// Placeholder credentials stand in for its own reader secret, so the record has a probe reader.
import { rheeMachine } from '../../supabase/functions/_shared/fixtures/rhee-routes.mjs';
import { shownMachine } from '../../supabase/functions/_shared/machines.mjs';

export const rheeShownMachine = shownMachine(rheeMachine({ MATT_OWNER_HEALTH_USER: 'test', MATT_OWNER_HEALTH_PASSWORD: 'test' }));
