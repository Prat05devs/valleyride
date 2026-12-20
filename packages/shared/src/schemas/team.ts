import { z } from 'zod';
import { indianMobile } from './checkin';

/** Back office roles an admin can give. Customers become staff or admin; investors are managed separately. */
export const TEAM_ROLES = ['staff', 'admin'] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

/** Admin: give an existing account (signed up on the website or app) back-office access. */
export const addTeamMemberSchema = z.object({ phone: indianMobile, role: z.enum(TEAM_ROLES) });
export type AddTeamMemberInput = z.infer<typeof addTeamMemberSchema>;

export interface TeamMemberDTO { id: string; name: string | null; phone: string; role: TeamRole }
