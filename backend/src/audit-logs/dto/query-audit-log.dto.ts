import { Type } from "class-transformer";
import { IsDate, IsInt, IsOptional, IsString, Max, Min } from "class-validator";


export class QueryAuditLogsDto
{
    @IsOptional()
    @IsString()
    action?: string;
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    actorUserId?: number;
    @IsOptional()
    @IsString()
    targetType?: string;
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    from?: Date;
    @IsOptional()
    @Type(() => Date)
    @IsDate()
    to?: Date;
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page?: number;
    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(200)
    limit?: number;
}