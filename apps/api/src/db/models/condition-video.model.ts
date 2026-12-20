import { DataTypes, Model, Sequelize, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import type { HandoverType } from '@valleyride/shared';

/**
 * The desk's answer to the condition video the rider sent on WhatsApp. No row means "waiting". The video itself
 * stays in the WhatsApp chat; only who checked it and when is stored (docs/RENTAL-SLIP-PICKUP-DESIGN.md §7.3).
 */
export class ConditionVideo extends Model<InferAttributes<ConditionVideo>, InferCreationAttributes<ConditionVideo>> {
  declare bookingId: string;
  declare type: HandoverType;
  declare status: 'RESEND' | 'CONFIRMED';
  declare note: string | null;
  declare confirmedAt: Date | null;
  declare confirmedBy: string | null;
  declare updatedBy: string;
  declare updatedAt: CreationOptional<Date>;

  static initModel(sequelize: Sequelize) {
    ConditionVideo.init({
      bookingId:   { type: DataTypes.UUID, primaryKey: true },
      type:        { type: DataTypes.STRING(6), primaryKey: true },
      status:      { type: DataTypes.STRING(10), allowNull: false },
      note:        { type: DataTypes.STRING(200) },
      confirmedAt: { type: DataTypes.DATE },
      confirmedBy: { type: DataTypes.UUID },
      updatedBy:   { type: DataTypes.UUID, allowNull: false },
      updatedAt:   DataTypes.DATE,
    }, { sequelize, tableName: 'condition_videos', underscored: true });
  }

  static associate(models: any) {
    ConditionVideo.belongsTo(models.User, { foreignKey: 'confirmedBy', as: 'confirmer' });
  }
}
