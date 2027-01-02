import {
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserService, type SafeUserProfile } from './user.service.js';
import { JwtGuard } from '../auth/jwtGuard.guard.js';
import { UpdateMyProfileDto } from './dto/update-my-profile.dto.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import type { WorkspaceWithRole } from '../workspace/workspace.service.js';

@ApiTags('User Profile')
@Controller(['users', 'user'])
export class UserController {
  constructor(private readonly userService: UserService) {}

  @ApiOperation({ summary: 'Get authenticated user profile' })
  @Get('/me')
  @UseGuards(JwtGuard)
  async getProfile(@Req() req: any): Promise<SafeUserProfile | null> {
    return await this.userService.getSafeProfile(req.user.id);
  }

  @ApiOperation({ summary: 'Update authenticated user safe profile fields' })
  @Patch('/me')
  @UseGuards(JwtGuard)
  async updateUser(
    @Req() req: any,
    @Body() updateProfileDto: UpdateMyProfileDto,
  ): Promise<string> {
    return await this.userService.updateUser(req.user.id, updateProfileDto);
  }

  @ApiOperation({ summary: 'Change authenticated user password' })
  @Patch('/me/password')
  @UseGuards(JwtGuard)
  async changePassword(
    @Req() req: any,
    @Body() changePasswordDto: ChangePasswordDto,
  ): Promise<string> {
    return await this.userService.changePassword(
      req.user.id,
      changePasswordDto,
    );
  }

  @ApiOperation({ summary: 'Soft-delete authenticated user account' })
  @Delete('/me')
  @UseGuards(JwtGuard)
  async deleteUser(@Req() req: any): Promise<string> {
    return await this.userService.deleteUser(req.user.id);
  }

  @ApiOperation({
    summary: 'List workspaces owned by or shared with authenticated user',
  })
  @Get('/me/workspaces')
  @UseGuards(JwtGuard)
  async getMyWorkpaces(@Req() req: any): Promise<WorkspaceWithRole[]> {
    return await this.userService.getMyWorkpaces(req.user.id);
  }
}
