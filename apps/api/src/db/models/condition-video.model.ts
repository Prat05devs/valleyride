import { DataTypes, Model, Sequelize, InferAttributes, InferCreationAttributes, CreationOptional } from 'sequelize';
import type { HandoverType } from '@valleyride/shared';

/**
 * The condition video and the desk's answer to it. No row means "waiting"; a WAITING row has an uploaded video nobody
 * has checked yet. The file is deleted 10 days after upload (fileKey becomes null, uploadedAt stays); who checked it
 * and when is kept (docs/RENTAL-SLIP-PICKUP-DESIGN.md §7). Videos sent on WhatsApp have no file here.
 */
export class ConditionVideo extends Model<InferAttributes<ConditionVideo>, InferCreationAttributes<ConditionVideo>> {
  declare bookingId: string;
  declare type: HandoverType;
  declare status: 'WAITING' | 'RESEND' | 'CONFIRMED';
  declare note: string | null;
  declare confirmedAt: Date | null;
  declare confirmedBy: string | null;
  declare fileKey: CreationOptional<string | null>;
  declare fileSize: CreationOptional<number | null>;
  declare uploadedAt: CreationOptional<Date | null>;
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
      fileKey:     { type: DataTypes.STRING(300) },
      fileSize:    { type: DataTypes.INTEGER },
      uploadedAt:  { type: DataTypes.DATE },
      updatedBy:   { type: DataTypes.UUID, allowNull: false },
      updatedAt:   DataTypes.DATE,
    }, { sequelize, tableName: 'condition_videos', underscored: true });
  }

  static associate(models: any) {
    ConditionVideo.belongsTo(models.User, { foreignKey: 'confirmedBy', as: 'confirmer' });
  }
}
