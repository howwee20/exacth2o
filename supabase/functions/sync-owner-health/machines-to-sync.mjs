import {loadMachine} from '../_shared/machines.mjs';

const text = value => typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * The machine a request names, or every registered machine whose health can be read: each with
 * its own address and reader login. A machine that cannot be read yet is left out, never given
 * another machine's address or login.
 */
export async function machinesToSync(admin, request, env, load = loadMachine) {
  const projectId = text(request?.project_id);
  const deviceId = text(request?.device_id);
  let query = admin.from('machine_installations').select('project_id,device_id');
  if (projectId || deviceId) {
    if (!projectId || !deviceId) return [];
    query = query.eq('project_id', projectId).eq('device_id', deviceId);
  }
  const {data, error} = await query;
  if (error) throw new Error(error.message);
  const found = [];
  for (const row of data ?? []) {
    try {
      const machine = await load(admin, row.project_id, row.device_id, env);
      if (!machine.registered || !machine.reader) continue;
      const [project, state] = await Promise.all([
        admin.from('projects').select('organization_id').eq('id', row.project_id).maybeSingle(),
        admin.from('device_runtime_state').select('device_name').eq('project_id', row.project_id).eq('device_id', row.device_id).maybeSingle(),
      ]);
      const organizationId = text(project.data?.organization_id);
      if (!organizationId) continue;
      found.push({
        label: machine.label,
        projectId: row.project_id,
        organizationId,
        deviceId: row.device_id,
        // A machine keeps the name it already reports under.
        deviceName: text(state.data?.device_name) ?? machine.label,
        baseUrl: machine.reader.baseUrl,
        user: machine.reader.user,
        password: machine.reader.password,
      });
    } catch (error) {
      console.error('health_sync_machine_skipped', row.project_id, String(error?.message ?? error).slice(0, 200));
    }
  }
  return found;
}
