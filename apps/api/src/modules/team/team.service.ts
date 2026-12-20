import { Op } from 'sequelize';
import type { AddTeamMemberInput, TeamMemberDTO, TeamRole } from '@valleyride/shared';
import { sequelize, User } from '../../db';
import { AppError } from '../../utils/AppError';
import { audit, type Actor } from '../../utils/audit';

const toDTO = (u: User): TeamMemberDTO => ({ id: u.id, name: u.fullName, phone: u.phone, role: u.role as TeamRole });

/**
 * Who can open the back office. A person signs up on the website first (so they choose their own password), then an
 * admin adds their mobile number here. Roles are read from the database on every request, so a change applies at once.
 */
export const teamService = {
  async list() {
    const rows = await User.findAll({ where: { role: { [Op.in]: ['staff', 'admin'] } }, order: [['role', 'ASC'], ['fullName', 'ASC']] });
    return rows.map(toDTO);
  },

  async add(actor: Actor, input: AddTeamMemberInput) {
    const user = await User.findOne({ where: { phone: input.phone } });
    if (!user) throw new AppError(404, 'NO_ACCOUNT', 'No account uses this number yet. Ask them to sign up on valleyride.in first, then add them here.');
    if (user.role === 'investor') throw new AppError(409, 'INVESTOR_ACCOUNT', 'This number belongs to a Valley Ride Capital investor. Use a different number for back-office access.');
    if (user.role === input.role) return toDTO(user);
    if (user.id === actor.id) throw new AppError(409, 'OWN_ROLE', 'You can’t change your own access. Ask another admin.');
    const from = user.role;
    await sequelize.transaction(async (t) => {
      await user.update({ role: input.role }, { transaction: t });
      await audit(actor, { action: 'team.add', entity: 'user', entityId: user.id, diff: { from, to: input.role } }, t);
    });
    return toDTO(user);
  },

  async remove(actor: Actor, id: string) {
    if (id === actor.id) throw new AppError(409, 'OWN_ROLE', 'You can’t remove your own access. Ask another admin.');
    const user = await User.findByPk(id);
    if (!user || !['staff', 'admin'].includes(user.role)) throw new AppError(404, 'NOT_FOUND', 'This person is not on the team.');
    if (user.role === 'admin' && (await User.count({ where: { role: 'admin' } })) <= 1) {
      throw new AppError(409, 'LAST_ADMIN', 'At least one admin must remain.');
    }
    const from = user.role;
    await sequelize.transaction(async (t) => {
      await user.update({ role: 'customer' }, { transaction: t });
      await audit(actor, { action: 'team.remove', entity: 'user', entityId: user.id, diff: { from, to: 'customer' } }, t);
    });
  },
};
